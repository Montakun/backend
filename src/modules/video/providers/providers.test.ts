import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s, type Database } from "../../../db";
import { backendEnv } from "../../../env";
import { createTestDb } from "../../../test/db";
import { fakeProvider } from "../../../test/video";
import {
  createMockProvider,
  createVideoProviders,
  estimateUsd,
  mayHaveArrived,
  providerFactories,
  promptHash,
  toVideoProviderError,
  VideoProviderError,
  withStandardErrors,
  type ProviderFactories,
  type ProviderName,
  type VideoProvider,
} from "./index";

describe("mock provider", () => {
  const input = { prompt: "cat", seconds: 6, aspect: "9:16" } as const;
  afterEach(() => vi.restoreAllMocks());

  it("runs, reports progress, then finishes with a sample clip of the right aspect and length", async () => {
    let t = 0;
    const p = createMockProvider({ durationMs: 1_000, now: () => t });
    const tall = await p.submit(input);
    const wide = await p.submit({ ...input, aspect: "16:9", seconds: 5 });
    t = 500;
    expect(await p.check(tall.externalId)).toEqual({ status: "running", progress: 50 });
    t = 1_000;
    expect(await p.check(tall.externalId)).toEqual({
      status: "done",
      url: "/api/samples/mock-9x16-8s.mp4",
    });
    expect(await p.check(wide.externalId)).toEqual({
      status: "done",
      url: "/api/samples/mock-16x9-5s.mp4",
    });
  });

  it.each([
    [0, 8_000],
    [0.5, 11_500],
    [1, 15_000],
  ])("takes 8–15 s by default (random %d → %d ms)", async (random, ms) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    let t = 0;
    const p = createMockProvider({ now: () => t });
    const { externalId } = await p.submit(input);
    t = ms - 1;
    expect((await p.check(externalId)).status).toBe("running");
    t = ms;
    expect((await p.check(externalId)).status).toBe("done");
  });

  it('fails a prompt with "#fail", only once the job is over', async () => {
    let t = 0;
    const p = createMockProvider({ durationMs: 10, now: () => t });
    const { externalId } = await p.submit({ ...input, prompt: "x #fail" });
    expect((await p.check(externalId)).status).toBe("running");
    t = 20;
    expect(await p.check(externalId)).toEqual({ status: "failed", error: "PROVIDER_ERROR" });
  });

  it("forgets a cancelled job", async () => {
    const p = createMockProvider();
    const { externalId } = await p.submit(input);
    await p.cancel!(externalId);
    await expect(p.check(externalId)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
});

describe("standard error codes", () => {
  const fetchFailed = (code: string) => new TypeError("fetch failed", { cause: { code } });
  const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

  it.each([
    ["a blocked prompt", new VideoProviderError("PROMPT_BLOCKED"), "PROMPT_BLOCKED"],
    ["AbortSignal.timeout", new DOMException("too slow", "TimeoutError"), "TIMEOUT"],
    ["an aborted request", new DOMException("aborted", "AbortError"), "TIMEOUT"],
    ["a connect timeout", fetchFailed("UND_ERR_CONNECT_TIMEOUT"), "TIMEOUT"],
    ["a refused connection", fetchFailed("ECONNREFUSED"), "PROVIDER_UNAVAILABLE"],
    ["HTTP 429", http(429), "PROVIDER_UNAVAILABLE"],
    ["HTTP 503", http(503), "PROVIDER_UNAVAILABLE"],
    ["HTTP 504", http(504), "TIMEOUT"],
    ["HTTP 400", http(400), "PROVIDER_ERROR"],
    ["a bug", new TypeError("x is undefined"), "PROVIDER_ERROR"],
    ["a thrown string", "boom", "PROVIDER_ERROR"],
  ])("maps %s", (_, err, code) => {
    expect(toVideoProviderError(err).code).toBe(code);
  });

  it("covers every call of a provider and keeps cancel optional", async () => {
    const fail = () => Promise.reject(http(503));
    const p = withStandardErrors(
      fakeProvider({ name: "fal", submit: fail, check: fail, cancel: fail }),
    );
    const code = { code: "PROVIDER_UNAVAILABLE", message: "HTTP 503" };
    await expect(p.submit({ prompt: "x", seconds: 5, aspect: "9:16" })).rejects.toMatchObject(code);
    await expect(p.check("1")).rejects.toMatchObject(code);
    await expect(p.cancel!("1")).rejects.toMatchObject(code);
    expect(
      withStandardErrors(fakeProvider({ name: "fal", submit: fail, check: fail })).cancel,
    ).toBeUndefined();
  });
});

describe("a request without an answer", () => {
  const failed = (code: string) => new TypeError("fetch failed", { cause: { code } });
  it.each([
    ["we stopped waiting", new DOMException("too slow", "TimeoutError"), true],
    ["no headers in time", failed("UND_ERR_HEADERS_TIMEOUT"), true],
    ["the connection was closed", failed("UND_ERR_SOCKET"), true],
    ["the connection was reset", failed("ECONNRESET"), true],
    ["a proxy gave up", Object.assign(new Error("gateway"), { status: 504 }), true],
    ["never connected", failed("UND_ERR_CONNECT_TIMEOUT"), false],
    ["nobody listens", failed("ECONNREFUSED"), false],
    ["refused", Object.assign(new Error("busy"), { status: 429 }), false],
    ["blocked by the provider", new VideoProviderError("PROMPT_BLOCKED"), false],
  ])("may have arrived or not: %s", (_, err, arrived) => {
    expect(mayHaveArrived(toVideoProviderError(err))).toBe(arrived);
  });
});

describe("provider registry", () => {
  let database: Database;
  beforeAll(async () => {
    database = await createTestDb({ seed: false });
  }, 60_000);
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.db.delete(s.providerConfig);
  });

  const fake = (name: ProviderName) => (): VideoProvider => ({ ...createMockProvider(), name });
  const registry = (
    defaultProvider: ProviderName = "mock",
    factories: ProviderFactories = providerFactories({}),
  ) => createVideoProviders({ db: database.db, defaultProvider, factories });
  const both = { mock: fake("mock"), fal: fake("fal") };
  const row = (name: string, enabled: boolean, isDefault: boolean) =>
    database.db.insert(s.providerConfig).values({ name, enabled, isDefault });

  it("falls back to DEFAULT_PROVIDER, which is mock unless set", async () => {
    expect(backendEnv({}).DEFAULT_PROVIDER).toBe("mock");
    expect(() => backendEnv({ DEFAULT_PROVIDER: "sora" })).toThrow();
    expect((await registry("mock", both).default()).name).toBe("mock");
    expect((await registry("fal", both).default()).name).toBe("fal");
  });

  it("prefers the enabled default of provider_config and follows changes to it", async () => {
    await row("fal", true, true);
    const r = registry("mock", both);
    expect((await r.default()).name).toBe("fal");
    await database.db
      .update(s.providerConfig)
      .set({ enabled: false })
      .where(eq(s.providerConfig.name, "fal"));
    expect((await r.default()).name).toBe("mock");
  });

  it("never starts new jobs on a disabled provider, but still finds its running ones", async () => {
    await row("mock", false, true);
    const r = registry("mock", both);
    await expect(r.default()).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(r.get("mock").name).toBe("mock");
  });

  it("keeps one instance per provider, so mock jobs survive between requests", async () => {
    const r = registry();
    const { externalId } = await (
      await r.default()
    ).submit({ prompt: "cat", seconds: 5, aspect: "9:16" });
    expect((await r.get("mock").check(externalId)).status).toBe("running");
  });

  it("refuses unknown and not yet implemented providers, and paid ones without a key", () => {
    for (const name of ["sora", "grok", "toString"])
      expect(() => registry().get(name)).toThrow(VideoProviderError);
    expect(() => registry().get("fal")).toThrow("FAL_KEY is not set");
    const withKey = registry("mock", providerFactories({ FAL_KEY: "k" }));
    expect(withKey.get("fal").model).toBe("fal-ai/wan/v2.2-a14b/text-to-video");
    expect(withKey.get("veo").model).toBe("fal-ai/veo3.1/lite");
  });
});

describe("prompt hash (Cách tính §5)", () => {
  const base = {
    provider: "fal",
    model: "wan",
    seconds: 6,
    aspect: "9:16",
    quality: "draft",
  };
  it("ignores spacing and case but keeps diacritics", () => {
    const a = promptHash({ ...base, prompt: "  Mèo phi hành gia  lướt ván " });
    const b = promptHash({ ...base, prompt: "mèo phi hành gia lướt ván" });
    const c = promptHash({ ...base, prompt: "meo phi hanh gia luot van" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(promptHash({ ...base, prompt: "x", quality: "final" })).not.toBe(
      promptHash({ ...base, prompt: "x" }),
    );
  });
  it("estimates 0.24 USD for 8 s at 0.03", () => {
    expect(estimateUsd(8, 0.03)).toBe(0.24);
  });
});
