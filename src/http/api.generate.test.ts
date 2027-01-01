import { count, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backendEnv } from "../env";
import { schema as s } from "../db";
import {
  canMove,
  createMockProvider,
  VideoProviderError,
  type VideoProvider,
} from "../modules/video";
import { saveSettings } from "../modules/settings";
import { createStorage } from "../storage";
import { createTestApi, type TestApi } from "../test/api";
import { fakeProvider } from "../test/video";

/** Generating a clip (MON-18): POST /api/generate, then polling GET /api/jobs/:id. */
const body = { prompt: "Mèo phi hành gia lướt ván", duration: 5, aspect: "9:16" };
const me = "lananh";

const jobRow = async (t: TestApi, id: string) =>
  (await t.db.select().from(s.generationJobs).where(eq(s.generationJobs.id, id)))[0]!;
const assetRows = (t: TestApi, id: string) =>
  t.db.select().from(s.assets).where(eq(s.assets.jobId, id));
const jobCount = async (t: TestApi) =>
  (await t.db.select({ n: count() }).from(s.generationJobs))[0]!.n;

describe("with the mock provider", () => {
  let t: TestApi;
  beforeAll(async () => {
    t = await createTestApi({
      videoFactories: {
        mock: () => createMockProvider({ durationMs: 10_000, now: () => t.now().getTime() }),
      },
    });
    await saveSettings(t.db, { user_daily_quota: 1_000 });
  }, 60_000);

  it("runs a job to a clip in the owner's library", async () => {
    const r = await t.call("POST", "/generate", { as: me, body });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      ...body,
      status: "running",
      cached: false,
      error: null,
      asset: null,
    });
    const { id } = r.json;

    t.advance(5_000);
    expect((await t.get(`/jobs/${id}`, me)).json).toMatchObject({
      status: "running",
      progress: 50,
    });

    t.advance(5_000);
    const done = (await t.get(`/jobs/${id}`, me)).json;
    expect(done).toMatchObject({
      status: "done",
      progress: 100,
      asset: { name: body.prompt, mime: "video/mp4", durationSec: 5 },
    });
    const job = await jobRow(t, id);
    const [asset, ...others] = await assetRows(t, id);
    expect(others).toEqual([]);
    expect(job.assetId).toBe(asset!.id);
    expect(asset).toMatchObject({ kind: "video", source: "ai", status: "ready" });
    expect(asset!.storageKey).toBe(`u/${job.ownerId}/${asset!.id}.mp4`);

    const file = await t.app.request(done.asset.url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("video/mp4");
    expect((await file.arrayBuffer()).byteLength).toBe(asset!.sizeBytes);
  });

  it('ends a "#fail" prompt with a standard code and no clip', async () => {
    const r = await t.call("POST", "/generate", { as: me, body: { ...body, prompt: "x #fail" } });
    t.advance(10_000);
    const job = (await t.get(`/jobs/${r.json.id}`, me)).json;
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "PROVIDER_ERROR" },
      asset: null,
    });
    expect(await assetRows(t, r.json.id)).toEqual([]);
  });

  it("makes no sample clips on a real server, but does in the Docker demo", async () => {
    const before = await jobCount(t);
    Object.assign(t.env, { deployed: true });
    try {
      const refused = await t.call("POST", "/generate", { as: me, body });
      expect(refused.status).toBe(503);
      expect(refused.json.error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(await jobCount(t)).toBe(before);
      Object.assign(t.env, { ALLOW_DEV_AUTH: true });
      expect((await t.call("POST", "/generate", { as: me, body })).status).toBe(201);
    } finally {
      Object.assign(t.env, { deployed: false, ALLOW_DEV_AUTH: false });
    }
  });

  it("shows a job to its owner only", async () => {
    const { id } = (await t.call("POST", "/generate", { as: me, body })).json;
    expect((await t.get(`/jobs/${id}`)).status).toBe(401);
    expect((await t.get(`/jobs/${id}`, "khanhvy")).status).toBe(404);
    expect((await t.get("/jobs/not-a-uuid", me)).status).toBe(404);
  });

  it.each([
    ["a 2 character prompt", { ...body, prompt: " ab " }],
    ["a 501 character prompt", { ...body, prompt: "x".repeat(501) }],
    ["6 seconds", { ...body, duration: 6 }],
    ["a square clip", { ...body, aspect: "1:1" }],
    ["no prompt", { duration: 5, aspect: "9:16" }],
  ])("refuses %s", async (_, bad) => {
    const before = await jobCount(t);
    const r = await t.call("POST", "/generate", { as: me, body: bad });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("BAD_REQUEST");
    expect(await jobCount(t)).toBe(before);
  });

  it("accepts the shortest and longest prompt, and needs sign-in", async () => {
    for (const prompt of ["abc", "x".repeat(500)])
      expect(
        (await t.call("POST", "/generate", { as: me, body: { ...body, prompt } })).status,
      ).toBe(201);
    expect((await t.call("POST", "/generate", { body })).status).toBe(401);
  });

  it("creates no job when no provider is available", async () => {
    const before = await jobCount(t);
    await t.db.update(s.providerConfig).set({ enabled: false });
    const r = await t.call("POST", "/generate", { as: me, body });
    await t.db.update(s.providerConfig).set({ enabled: true });
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(await jobCount(t)).toBe(before);
  });
});

describe("with a provider that misbehaves", () => {
  const submit = vi.fn<VideoProvider["submit"]>();
  const check = vi.fn<VideoProvider["check"]>();
  const clipUrl = "https://cdn.example.com/clip";
  const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
  const serve = (make: () => Response | Promise<Response>) => {
    const f = vi.fn(async () => make());
    vi.stubGlobal("fetch", f);
    return f;
  };
  let t: TestApi;
  let put: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const storage = createStorage(backendEnv({ NODE_ENV: "test", UPLOAD_DIR: "/nonexistent" }));
    put = vi.spyOn(storage, "put");
    t = await createTestApi({
      storage,
      videoFactories: { mock: () => fakeProvider({ name: "mock", submit, check }) },
    });
    await saveSettings(t.db, { user_daily_quota: 1_000 });
  }, 60_000);
  beforeEach(() => {
    submit.mockReset().mockResolvedValue({ externalId: "ext-1" });
    check.mockReset().mockResolvedValue({ status: "running" });
    put.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  let n = 0;
  /** A new prompt each time, so no job is answered from the prompt cache. */
  const start = async () =>
    (
      await t.call("POST", "/generate", {
        as: me,
        body: { ...body, prompt: `${body.prompt} ${++n}` },
      })
    ).json.id as string;
  const poll = async (id: string) => {
    t.advance(3_000);
    return (await t.get(`/jobs/${id}`, me)).json;
  };

  it("sends the request to the provider and keeps its job id", async () => {
    const id = await start();
    expect(submit).toHaveBeenCalledWith({
      prompt: `${body.prompt} ${n}`,
      seconds: 5,
      aspect: "9:16",
      quality: "draft",
    });
    await poll(id);
    expect(check).toHaveBeenCalledWith("ext-1");
  });

  it("asks the provider at most once per 3 seconds, however many polls arrive", async () => {
    const id = await start();
    await Promise.all([1, 2, 3, 4].map(() => t.get(`/jobs/${id}`, me)));
    expect(check).toHaveBeenCalledTimes(1);
    t.advance(2_999);
    await t.get(`/jobs/${id}`, me);
    expect(check).toHaveBeenCalledTimes(1);
    t.advance(1);
    await t.get(`/jobs/${id}`, me);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("returns a refused prompt as a failed job, and never asks about it", async () => {
    submit.mockRejectedValue(new VideoProviderError("PROMPT_BLOCKED", "secret provider detail"));
    const r = await t.call("POST", "/generate", { as: me, body });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ status: "failed", error: { code: "PROMPT_BLOCKED" } });
    expect(r.text).not.toContain("secret provider detail");
    expect((await poll(r.json.id)).status).toBe("failed");
    expect(check).not.toHaveBeenCalled();
  });

  it.each(["PROVIDER_UNAVAILABLE", "TIMEOUT"] as const)(
    "keeps the job when a check ends in %s, and finishes it later",
    async (code) => {
      const id = await start();
      check.mockRejectedValueOnce(new VideoProviderError(code));
      expect((await poll(id)).status).toBe("running");
      check.mockResolvedValue({ status: "done", url: clipUrl });
      serve(() => new Response(mp4));
      expect((await poll(id)).status).toBe("done");
    },
  );

  it("downloads the clip and takes its type from the bytes", async () => {
    const id = await start();
    check.mockResolvedValue({ status: "done", url: clipUrl });
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
    serve(() => new Response(webm, { headers: { "content-type": "video/mp4" } }));
    expect(await poll(id)).toMatchObject({ status: "done", asset: { mime: "video/webm" } });
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/\.webm$/), "video/webm", webm);
  });

  it.each([
    ["is a web page", clipUrl, () => new Response("<html>")],
    ["is gone", clipUrl, () => new Response("", { status: 404 })],
    ["is not https", "http://169.254.169.254/x", () => new Response(mp4)],
  ])("fails when the clip %s", async (_, url, response) => {
    const id = await start();
    check.mockResolvedValue({ status: "done", url });
    const f = serve(response);
    expect(await poll(id)).toMatchObject({ status: "failed", error: { code: "PROVIDER_ERROR" } });
    if (!url.startsWith("https")) expect(f).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("does not lose the clip when storage is down: the next poll saves it", async () => {
    const id = await start();
    check.mockResolvedValue({ status: "done", url: clipUrl });
    serve(() => new Response(mp4));
    put.mockRejectedValueOnce(new Error("R2 is down"));
    t.advance(3_000);
    expect((await t.get(`/jobs/${id}`, me)).status).toBe(500);
    expect((await jobRow(t, id)).status).toBe("running");
    expect((await poll(id)).status).toBe("done");
    expect(await assetRows(t, id)).toHaveLength(1);
  });

  it("downloads once while a slow download is still running", async () => {
    const id = await start();
    check.mockResolvedValue({ status: "done", url: clipUrl });
    let finish = () => {};
    const f = serve(() => new Promise((ok) => (finish = () => ok(new Response(mp4)))));
    const first = poll(id);
    await vi.waitFor(() => expect(f).toHaveBeenCalled());
    expect((await poll(id)).status).toBe("running");
    finish();
    expect((await first).status).toBe("done");
    expect(f).toHaveBeenCalledTimes(1);
    expect(await assetRows(t, id)).toHaveLength(1);
  });

  it("keeps a job canceled while its clip was downloading", async () => {
    const id = await start();
    check.mockResolvedValue({ status: "done", url: clipUrl });
    serve(async () => {
      await t.db
        .update(s.generationJobs)
        .set({ status: "canceled" })
        .where(eq(s.generationJobs.id, id));
      return new Response(mp4);
    });
    expect(await poll(id)).toMatchObject({ status: "canceled", asset: null });
    expect(await assetRows(t, id)).toEqual([]);
  });
});

it("only allows queued → running → done, failed or canceled", () => {
  const all = ["queued", "running", "done", "failed", "canceled"] as const;
  const allowed = all.flatMap((a) => all.filter((b) => canMove(a, b)).map((b) => `${a} → ${b}`));
  expect(allowed).toEqual([
    "queued → running",
    "queued → failed",
    "queued → canceled",
    "running → done",
    "running → failed",
    "running → canceled",
  ]);
});
