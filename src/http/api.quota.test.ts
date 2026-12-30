import { eq, inArray } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { DEFAULT_SETTINGS, saveSettings } from "../modules/settings";
import { VideoProviderError, type VideoProvider } from "../modules/video";
import { vnDayStart } from "../shared/core";
import { createTestApi, type TestApi } from "../test/api";
import { fakeProvider } from "../test/video";

/** Daily clip quota (MON-85): 10 per person, 30 per team, counted by Vietnam day. */
const submit = vi.fn<VideoProvider["submit"]>();
const check = vi.fn<VideoProvider["check"]>();
const HOUR = 3_600_000;
let t: TestApi;

beforeAll(async () => {
  t = await createTestApi({
    videoFactories: { mock: () => fakeProvider({ name: "mock", submit, check }) },
  });
}, 60_000);
beforeEach(async () => {
  submit.mockReset().mockResolvedValue({ externalId: "x" });
  check.mockReset().mockResolvedValue({ status: "running" });
  await t.db.delete(s.quotaCounters);
  await t.db.update(s.profiles).set({ teamId: null });
  await t.db.delete(s.generationJobs);
  await t.db.delete(s.teams);
  await saveSettings(t.db, { ...DEFAULT_SETTINGS });
});

const generate = (as: string) =>
  t.call("POST", "/generate", { as, body: { prompt: "a cat", duration: 5, aspect: "9:16" } });
const many = (as: string, n: number) =>
  Promise.all(Array.from({ length: n }, () => generate(as))).then((r) => r.map((x) => x.status));
const quota = async (as: string) => (await t.get("/generate", as)).json.quota;
const created = (codes: number[]) => codes.filter((c) => c === 201).length;
async function team(handles: string[], dailyQuota?: number) {
  const [row] = await t.db.insert(s.teams).values({ name: "Biển", dailyQuota }).returning();
  await t.db.update(s.profiles).set({ teamId: row!.id }).where(inArray(s.profiles.handle, handles));
}

describe("per person", () => {
  it("allows exactly 10, even when asked for all at once", async () => {
    expect(created(await many("lananh", 13))).toBe(10);
    expect(submit).toHaveBeenCalledTimes(10);
    const r = await generate("lananh");
    expect(r.status).toBe(429);
    expect(r.json.error).toMatchObject({
      code: "QUOTA_EXCEEDED",
      details: { scope: "user", limit: 10 },
    });
    expect((await quota("lananh")).user).toEqual({ limit: 10, used: 10, remaining: 0 });
    // Somebody else is not affected.
    expect((await generate("khanhvy")).status).toBe(201);
  });

  it("starts again at midnight in Hà Nội", async () => {
    await many("lananh", 10);
    const refused = await generate("lananh");
    const resetAt = new Date(refused.json.error.details.resetAt);
    expect(resetAt).toEqual(new Date(vnDayStart(t.now()).getTime() + 24 * HOUR));
    const wait = resetAt.getTime() - t.now().getTime();
    expect(Number(refused.headers.get("retry-after")) * 1000).toBe(wait);
    t.advance(wait - 1);
    expect((await generate("lananh")).status).toBe(429);
    t.advance(1);
    expect((await generate("lananh")).status).toBe(201);
    expect((await quota("lananh")).user.used).toBe(1);
  });

  it("follows the setting, and 0 closes generation", async () => {
    await saveSettings(t.db, { user_daily_quota: 2 });
    expect(created(await many("lananh", 3))).toBe(2);
    await saveSettings(t.db, { user_daily_quota: 0 });
    expect((await generate("khanhvy")).status).toBe(429);
  });
});

describe("per team", () => {
  it("shares one limit, and a refusal does not use up the person's own", async () => {
    await team(["lananh", "khanhvy"], 3);
    expect(created(await many("lananh", 2))).toBe(2);
    expect((await generate("khanhvy")).status).toBe(201);
    const r = await generate("khanhvy");
    expect(r.json.error.details).toMatchObject({ scope: "team", limit: 3 });
    expect(await quota("khanhvy")).toMatchObject({
      user: { used: 1 },
      team: { limit: 3, used: 3, remaining: 0 },
    });
  });

  it("uses 30 when the team has no number of its own, and none without a team", async () => {
    expect((await quota("lananh")).team).toBeNull();
    await team(["lananh"]);
    expect((await quota("lananh")).team).toEqual({ limit: 30, used: 0, remaining: 30 });
  });
});

describe("a job without a clip", () => {
  it("is given back once when the provider refuses it", async () => {
    await team(["lananh"]);
    submit.mockRejectedValueOnce(new VideoProviderError("PROMPT_BLOCKED"));
    expect((await generate("lananh")).json.status).toBe("failed");
    expect(await quota("lananh")).toMatchObject({ user: { used: 0 }, team: { used: 0 } });
  });

  it("is given back on the day it was counted, not today", async () => {
    const { id } = (await generate("lananh")).json;
    t.advance(24 * HOUR);
    await generate("lananh");
    check.mockResolvedValue({ status: "failed", error: "PROVIDER_ERROR" });
    // Two tabs see the failure; it counts once.
    await Promise.all([t.get(`/jobs/${id}`, "lananh"), t.get(`/jobs/${id}`, "lananh")]);
    t.advance(5_000);
    await t.get(`/jobs/${id}`, "lananh");
    const rows = await t.db.select().from(s.quotaCounters).orderBy(s.quotaCounters.day);
    expect(rows.map((r) => r.used)).toEqual([0, 1]);
    const [job] = await t.db.select().from(s.generationJobs).where(eq(s.generationJobs.id, id));
    expect(job).toMatchObject({ status: "failed", countsQuota: false });
  });

  it("is not counted when the request itself is wrong", async () => {
    await t.call("POST", "/generate", { as: "lananh", body: { prompt: "a" } });
    expect((await quota("lananh")).user.used).toBe(0);
    expect((await t.get("/generate")).status).toBe(401);
  });
});
