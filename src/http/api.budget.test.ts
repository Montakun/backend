import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { DEFAULT_SETTINGS, saveSettings } from "../modules/settings";
import { VideoProviderError, type VideoProvider } from "../modules/video";
import { createTestApi, type TestApi } from "../test/api";
import { fakeProvider } from "../test/video";

/** Hard budget (MON-87). The fake paid provider costs 0.04 USD a second: 0.20 for 5 s. */
const submit = vi.fn<VideoProvider["submit"]>();
const check = vi.fn<VideoProvider["check"]>();
const send = vi.fn(async (_: { subject: string; text: string }) => {});
const me = "lananh";
let t: TestApi;
let n = 0;

beforeAll(async () => {
  t = await createTestApi({
    mailer: { enabled: true, send },
    videoFactories: {
      mock: () => fakeProvider({ name: "mock", submit, check }),
      fal: () => fakeProvider({ name: "fal", paid: true, submit, check }),
    },
  });
  await t.db.update(s.providerConfig).set({ isDefault: false });
  await setFal({ enabled: true, isDefault: true, priceDraftUsd: "0.04" });
}, 60_000);
beforeEach(async () => {
  submit.mockReset().mockResolvedValue({ externalId: "x" });
  check.mockReset().mockResolvedValue({ status: "running" });
  send.mockReset().mockResolvedValue(undefined);
  await t.db.delete(s.usageLedger);
  await t.db.delete(s.generationJobs);
  await saveSettings(t.db, { ...DEFAULT_SETTINGS, user_daily_quota: 1_000, budget_usd: 1 });
  const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(mp4)),
  );
});
afterEach(() => vi.unstubAllGlobals());

const setFal = (set: Partial<typeof s.providerConfig.$inferInsert>) =>
  t.db.update(s.providerConfig).set(set).where(eq(s.providerConfig.name, "fal"));
const generate = (extra: object = {}) =>
  t.call("POST", "/generate", {
    as: me,
    body: { prompt: `a cat ${++n}`, duration: 5, aspect: "9:16", ...extra },
  });
const DONE = { status: "done", url: "https://cdn.example.com/a.mp4" } as const;
async function finish(result: Awaited<ReturnType<VideoProvider["check"]>> = DONE) {
  const { id } = (await generate()).json;
  check.mockResolvedValue(result);
  return (await t.get(`/jobs/${id}`, me)).json;
}
const ledger = () => t.db.select().from(s.usageLedger);

describe("the limit", () => {
  it("lets exactly the affordable clips through, even when asked for all at once", async () => {
    const codes = (await Promise.all([...Array(8)].map(() => generate()))).map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(5); // 5 × 0.20 = 1.00
    expect(submit).toHaveBeenCalledTimes(5);
    const r = await generate();
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe("BUDGET_EXCEEDED");
    // What we spend is nobody's business but ours.
    expect(r.text).not.toMatch(/\d+\.\d+|usd/i);
  });

  it("starts again with the month in Hà Nội", async () => {
    await saveSettings(t.db, { budget_usd: 0.2 });
    expect((await finish()).status).toBe("done");
    expect((await generate()).status).toBe(503);
    const newYear = Date.parse("2026-12-31T17:00:00Z"); // 00:00 on 1 January in Hà Nội
    t.advance(newYear - t.now().getTime() - 1);
    expect((await generate()).status).toBe(503);
    t.advance(1);
    expect((await generate()).status).toBe(201);
  });

  it("does not use up the person's quota when it refuses", async () => {
    await saveSettings(t.db, { budget_usd: 0.1 });
    const used = async () => (await t.get("/generate", me)).json.quota.user.used;
    const before = await used();
    expect((await generate()).status).toBe(503);
    expect(await used()).toBe(before);
  });

  it("frees the money of a job that failed for nothing", async () => {
    await saveSettings(t.db, { budget_usd: 0.2 });
    expect((await finish({ status: "failed", error: "PROVIDER_ERROR" })).status).toBe("failed");
    expect(await ledger()).toEqual([]);
    submit.mockRejectedValueOnce(new VideoProviderError("PROMPT_BLOCKED"));
    expect((await generate()).json.status).toBe("failed");
    expect((await generate()).status).toBe(201);
    expect((await generate()).status).toBe(503);
  });

  it("keeps free providers open when the money is gone", async () => {
    await saveSettings(t.db, { budget_usd: 0 });
    expect((await generate()).status).toBe(503);
    await setFal({ isDefault: false });
    const r = await generate(); // DEFAULT_PROVIDER: mock
    await setFal({ isDefault: true });
    expect(r.status).toBe(201);
  });

  it("refuses a paid provider without a price: the budget could not stop it", async () => {
    await setFal({ priceDraftUsd: "0" });
    const r = await generate();
    await setFal({ priceDraftUsd: "0.04" });
    expect(r.json.error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("the ledger", () => {
  it("books a finished clip once, at the price it was started with", async () => {
    const { id } = (await generate({ duration: 8 })).json;
    await setFal({ priceDraftUsd: "9" });
    check.mockResolvedValue(DONE);
    await t.get(`/jobs/${id}`, me);
    await t.get(`/jobs/${id}`, me);
    await setFal({ priceDraftUsd: "0.04" });
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      jobId: id,
      provider: "fal",
      quality: "draft",
      seconds: 8,
      unitPriceUsd: "0.0400",
      actualUsd: "0.3200",
    });
    const [job] = await t.db.select().from(s.generationJobs).where(eq(s.generationJobs.id, id));
    expect(job).toMatchObject({ estimateUsd: "0.3200", actualUsd: "0.3200" });
  });

  it("books a clip the provider made but we could not use", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>")),
    );
    expect((await finish()).status).toBe("failed");
    expect((await ledger()).map((r) => r.actualUsd)).toEqual(["0.2000"]);
  });

  it("books a clip that was sent without an answer, because the provider may bill it", async () => {
    await saveSettings(t.db, { budget_usd: 0.2 });
    submit.mockRejectedValueOnce(new DOMException("The operation timed out", "TimeoutError"));
    const r = await generate();
    expect(r.json).toMatchObject({ status: "failed", error: { code: "TIMEOUT" } });
    expect((await ledger()).map((l) => [l.jobId, l.actualUsd])).toEqual([[r.json.id, "0.2000"]]);
    expect((await generate()).json.error.code).toBe("BUDGET_EXCEEDED");
  });

  it("books nothing when the request never reached the provider", async () => {
    submit.mockRejectedValueOnce(
      Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }),
    );
    expect((await generate()).json.error.code).toBe("TIMEOUT");
    expect(await ledger()).toEqual([]);
  });

  it("books nothing for a clip from the cache", async () => {
    const body = { prompt: "same words", fresh: false };
    const { id } = (await generate(body)).json;
    check.mockResolvedValue(DONE);
    await t.get(`/jobs/${id}`, me);
    expect((await generate(body)).json.cached).toBe(true);
    expect(await ledger()).toHaveLength(1);
  });
});

describe("the 80% warning", () => {
  it("is mailed once, when spending passes the line", async () => {
    for (let i = 0; i < 3; i++) await finish();
    expect(send).not.toHaveBeenCalled(); // 0.60 of 1.00
    await finish();
    await finish();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].text).toContain("0.80 of 1.00 USD this month (80%)");
  });

  it("does not lose the clip when the mail cannot be sent", async () => {
    await saveSettings(t.db, { budget_usd: 0.2 });
    send.mockRejectedValue(new Error("mail is down"));
    expect((await finish()).status).toBe("done");
  });
});
