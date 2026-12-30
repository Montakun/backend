import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import type { VideoProvider } from "../modules/video";
import { createTestApi, PNG, type TestApi } from "../test/api";
import { fakeProvider } from "../test/video";

/** Image-to-video (MON-92): a picture from the library as the first frame. */
const submit = vi.fn<VideoProvider["submit"]>();
const check = vi.fn<VideoProvider["check"]>();
const me = "lananh";
let t: TestApi;

beforeAll(async () => {
  t = await createTestApi({
    videoFactories: {
      mock: () => fakeProvider({ name: "mock", imageModel: "image-model", submit, check }),
      grok: () => fakeProvider({ name: "grok", submit, check }),
    },
  });
}, 60_000);
beforeEach(() => {
  submit.mockReset().mockResolvedValue({ externalId: "x" });
  check.mockReset().mockResolvedValue({ status: "running" });
});

async function picture(as = me, bytes = PNG) {
  const { json } = await t.call("POST", "/uploads", {
    as,
    body: { fileName: "a.png", mime: "image/png", size: bytes.length, purpose: "library" },
  });
  await t.app.request(json.uploadUrl, {
    method: "PUT",
    headers: json.headers,
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  t.advance(1_000);
  return (await t.call("POST", "/assets", { as, body: { key: json.key, width: 4, height: 4 } }))
    .json.id as string;
}
const generate = (imageAssetId?: string, extra: object = {}) =>
  t.call("POST", "/generate", {
    as: me,
    body: { prompt: "it moves", duration: 5, aspect: "9:16", imageAssetId, ...extra },
  });

describe("starting from a picture", () => {
  it("hands the picture to the provider and records the image model", async () => {
    const id = await picture();
    const r = await generate(id);
    expect(r.json).toMatchObject({ status: "running", imageAssetId: id });
    const { image } = submit.mock.calls[0]![0];
    expect(image).toMatchObject({ mime: "image/png" });
    expect(new Uint8Array(image!.bytes)).toEqual(PNG);
    const [job] = await t.db
      .select()
      .from(s.generationJobs)
      .where(eq(s.generationJobs.id, r.json.id));
    expect(job!.model).toBe("image-model");
    expect((await generate()).json.imageAssetId).toBeNull();
    expect(submit.mock.lastCall![0].image).toBeUndefined();
  });

  it("takes only the viewer's own usable pictures", async () => {
    const video = await picture();
    await t.db
      .update(s.assets)
      .set({ kind: "video", mime: "video/mp4" })
      .where(eq(s.assets.id, video));
    const removed = await picture();
    await t.db.update(s.assets).set({ deletedAt: new Date() }).where(eq(s.assets.id, removed));
    for (const id of [
      await picture("khanhvy"),
      removed,
      video,
      "00000000-0000-4000-8000-0000000000ff",
      "not-an-id",
    ])
      expect((await generate(id)).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("is off, and says so, with a model that cannot do it", async () => {
    const id = await picture();
    const options = async () => (await t.get("/generate", me)).json.imageToVideo;
    expect(await options()).toBe(true);
    await t.db.update(s.providerConfig).set({ isDefault: false });
    await t.db.insert(s.providerConfig).values({ name: "grok", enabled: true, isDefault: true });
    expect(await options()).toBe(false);
    const r = await generate(id);
    await t.db.delete(s.providerConfig).where(eq(s.providerConfig.name, "grok"));
    expect(r.status).toBe(400);
    expect(r.json.error.details.reason).toBe("image_to_video_unavailable");
  });

  it("reuses a clip only for the same picture, whoever uploaded it", async () => {
    const a = await picture();
    const sameBytes = await picture();
    const other = await picture(me, new Uint8Array([...PNG, 1]));
    const words = { prompt: "cache me" };
    const first = (await generate(a, words)).json;
    check.mockResolvedValue({ status: "done", url: "/api/samples/mock-9x16-5s.mp4" });
    await t.get(`/jobs/${first.id}`, me);
    expect((await generate(sameBytes, words)).json.cached).toBe(true);
    expect((await generate(other, words)).json.cached).toBe(false);
    expect((await generate(undefined, words)).json.cached).toBe(false);
  });
});

describe("GET /api/assets", () => {
  it("pages through the viewer's own library, newest first, by kind", async () => {
    const mine: string[] = [];
    for (let i = 0; i < 3; i++) mine.unshift(await picture("minhthu"));
    await picture("khanhvy");
    const page = async (q: string) => (await t.get(`/assets?${q}`, "minhthu")).json;
    const one = await page("kind=image&limit=2");
    expect(one.items.map((a: { id: string }) => a.id)).toEqual(mine.slice(0, 2));
    const two = await page(`kind=image&limit=2&cursor=${one.nextCursor}`);
    expect(two.items.map((a: { id: string }) => a.id)).toEqual(mine.slice(2));
    expect(two.nextCursor).toBeNull();
    expect((await page("kind=video")).items).toEqual([]);
    expect((await t.get("/assets")).status).toBe(401);
    const forged = Buffer.from('["x","y"]').toString("base64url");
    expect((await t.get(`/assets?cursor=${forged}`, "minhthu")).status).toBe(400);
  });
});
