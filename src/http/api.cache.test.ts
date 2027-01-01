import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { createMockProvider, type VideoProvider } from "../modules/video";
import { createTestApi, type TestApi } from "../test/api";

/** Prompt cache (MON-86): the same request gets the existing clip, free and at once. */
let t: TestApi;
let submit: ReturnType<typeof vi.fn<VideoProvider["submit"]>>;
const body = { prompt: "Mèo phi hành gia", duration: 5, aspect: "9:16" };

beforeAll(async () => {
  t = await createTestApi({
    videoFactories: {
      mock: () => {
        const mock = createMockProvider({ durationMs: 0 });
        submit = vi.fn(mock.submit);
        return { ...mock, submit: (input) => submit(input) };
      },
    },
  });
}, 60_000);
beforeEach(async () => {
  await t.db.delete(s.promptCache);
  await t.db.delete(s.quotaCounters);
  submit?.mockClear();
});

const generate = async (as: string, extra: object = {}) =>
  (await t.call("POST", "/generate", { as, body: { ...body, ...extra } })).json;
const finish = async (as: string, extra: object = {}) =>
  (await t.get(`/jobs/${(await generate(as, extra)).id}`, as)).json;
const used = async (as: string) => (await t.get("/generate", as)).json.quota.user.used;

describe("prompt cache", () => {
  it("answers the same request at once, without the provider or the quota", async () => {
    const first = await finish("lananh");
    expect(first).toMatchObject({ status: "done", cached: false });

    const again = await generate("khanhvy", { prompt: "  mèo   PHI hành gia " });
    expect(again).toMatchObject({ status: "done", progress: 100, cached: true });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(await used("khanhvy")).toBe(0);
    // Her own library entry, under her own words, showing the same file.
    expect(again.asset.id).not.toBe(first.asset.id);
    expect(again.asset).toMatchObject({ name: "mèo   PHI hành gia", url: first.asset.url });
    const [mine] = await t.db.select().from(s.assets).where(eq(s.assets.id, again.asset.id));
    const [her] = await t.db.select().from(s.profiles).where(eq(s.profiles.handle, "khanhvy"));
    expect(mine).toMatchObject({ ownerId: her!.id, jobId: again.id, source: "ai" });
    expect((await t.get(`/jobs/${again.id}`, "khanhvy")).json).toEqual(again);

    const [row] = await t.db.select().from(s.promptCache);
    expect(row).toMatchObject({ hitCount: 1, assetId: first.asset.id });
    expect(row!.lastHitAt).toEqual(t.now());
  });

  it.each([
    ["words", { prompt: "Meo phi hanh gia" }],
    ["length", { duration: 8 }],
    ["shape", { aspect: "16:9" }],
  ])("makes a new clip for another %s", async (_, extra) => {
    await finish("lananh");
    expect(await generate("lananh", extra)).toMatchObject({ status: "running", cached: false });
  });

  it('makes a new clip with "fresh", counts it, and hands that one out from then on', async () => {
    const old = await finish("lananh");
    const renewed = await finish("lananh", { fresh: true });
    expect(renewed.cached).toBe(false);
    expect(renewed.asset.url).not.toBe(old.asset.url);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(await used("lananh")).toBe(2);
    expect((await generate("khanhvy")).asset.url).toBe(renewed.asset.url);
  });

  it("still answers when the quota is used up", async () => {
    await finish("lananh");
    await t.db.update(s.quotaCounters).set({ used: 10 });
    expect(await generate("lananh")).toMatchObject({ status: "done", cached: true });
  });

  it("does not hand out failed jobs or removed clips", async () => {
    await finish("lananh", { prompt: "x #fail" });
    expect(await generate("lananh", { prompt: "x #fail" })).toMatchObject({ cached: false });
    const first = await finish("lananh");
    await t.db
      .update(s.assets)
      .set({ deletedAt: new Date() })
      .where(eq(s.assets.id, first.asset.id));
    expect(await generate("lananh")).toMatchObject({ status: "running", cached: false });
  });
});
