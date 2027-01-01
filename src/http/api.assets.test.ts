import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, PNG, type TestApi } from "../test/api";

/** Library uploads (MON-73): POST /api/uploads → PUT → POST /api/assets. */
let t: TestApi;
const me = "lananh";
const MP4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
const WAV = new Uint8Array(Buffer.from("RIFF\0\0\0\0WAVEfmt "));
const video = { durationSec: 4.2, width: 1080, height: 1920 };

beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

const sign = (fileName: string, mime: string, size: number, as = me, purpose = "library") =>
  t.call("POST", "/uploads", { as, body: { fileName, mime, size, purpose } });
async function upload(
  fileName: string,
  mime: string,
  bytes: Uint8Array,
  as = me,
  purpose?: string,
) {
  const { json } = await sign(fileName, mime, bytes.length, as, purpose);
  const put = await t.app.request(json.uploadUrl, {
    method: "PUT",
    headers: json.headers,
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  expect(put.status).toBe(204);
  return json.key as string;
}
const finalize = (body: object, as = me) => t.call("POST", "/assets", { as, body });

describe("finalize upload", () => {
  it("adds a video with its thumbnail to the library", async () => {
    const key = await upload("clip biển.mp4", "video/mp4", MP4);
    const thumbnailKey = await upload("thumb.png", "image/png", PNG);
    const r = await finalize({ key, thumbnailKey, hasAudio: true, ...video });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      kind: "video",
      source: "upload",
      name: "clip biển.mp4",
      mime: "video/mp4",
      ...video,
    });
    for (const [url, type] of [
      [r.json.url, "video/mp4"],
      [r.json.thumbnailUrl, "image/png"],
    ])
      expect((await t.app.request(url)).headers.get("content-type")).toBe(type);
    const [row] = await t.db.select().from(s.assets).where(eq(s.assets.id, r.json.id));
    expect(row).toMatchObject({ storageKey: key, thumbnailKey, sizeBytes: MP4.length });
    expect(key).toContain(r.json.id);
  });

  it("returns the same asset when called again, and does not bring back a removed one", async () => {
    const key = await upload("a.png", "image/png", PNG);
    const body = { key, width: 10, height: 20 };
    const first = await finalize(body);
    const again = await finalize({ ...body, name: "other" });
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    await t.db
      .update(s.assets)
      .set({ deletedAt: new Date() })
      .where(eq(s.assets.id, first.json.id));
    expect((await finalize(body)).status).toBe(409);
  });

  it("takes audio with a duration only", async () => {
    const key = await upload("nhạc.wav", "audio/wav", WAV);
    const r = await finalize({ key, durationSec: 30 });
    expect(r.json).toMatchObject({ kind: "audio", durationSec: 30, width: null });
  });

  it("says which facts are missing for each kind", async () => {
    const key = await upload("b.mp4", "video/mp4", MP4);
    const r = await finalize({ key, durationSec: 3 });
    expect(r.status).toBe(400);
    expect(r.json.error.details.missing).toEqual(["width", "height"]);
  });

  it("refuses a file that has not arrived, is someone else's, or was signed for a prompt", async () => {
    const pending = (await sign("c.mp4", "video/mp4", 12)).json.key;
    expect((await finalize({ key: pending, ...video })).status).toBe(409);
    const theirs = await upload("d.mp4", "video/mp4", MP4, "khanhvy");
    expect((await finalize({ key: theirs, ...video })).status).toBe(400);
    const prompt = await upload("e.mp4", "video/mp4", MP4, me, "prompt-media");
    expect((await finalize({ key: prompt, ...video })).status).toBe(400);
    const mine = await upload("f.mp4", "video/mp4", MP4);
    expect((await finalize({ key: mine, thumbnailKey: mine, ...video })).status).toBe(400);
    expect((await finalize({ key: mine, thumbnailKey: theirs, ...video })).status).toBe(400);
    expect((await t.call("POST", "/assets", { body: { key: mine, ...video } })).status).toBe(401);
  });
});

describe("library upload limits", () => {
  it("allows 200 MB of footage, 30 MB of music and 10 MB pictures, and nothing else", async () => {
    const mb = 1024 * 1024;
    expect((await sign("x.mov", "video/quicktime", 200 * mb)).status).toBe(200);
    expect((await sign("x.mp3", "audio/mpeg", 30 * mb)).status).toBe(200);
    expect((await sign("x.m4a", "audio/x-m4a", 30 * mb)).status).toBe(200);
    expect((await sign("x.m4a", "audio/mp4", 30 * mb + 1)).status).toBe(413);
    expect((await sign("x.webp", "image/webp", 10 * mb)).status).toBe(200);
    expect((await sign("x.jpg", "image/jpeg", 10 * mb + 1)).status).toBe(413);
    expect((await sign("x.gif", "image/gif", 10)).status).toBe(400);
    expect((await sign("x.mp4", "video/mp4", 200 * mb + 1)).status).toBe(413);
    expect((await sign("x.zip", "application/zip", 10)).status).toBe(400);
    // Prompt results keep their own limits.
    expect((await sign("x.mp4", "video/mp4", 101 * mb, me, "prompt-media")).status).toBe(413);
    expect((await sign("x.mp3", "audio/mpeg", 10, me, "prompt-media")).status).toBe(400);
  });

  it("takes 1,000 MB in 24 hours from one person, also when asked many times at once", async () => {
    const mb = 1024 * 1024;
    const who = "khanhvy";
    const big = (as = who, purpose?: string) => sign("x.mp4", "video/mp4", 200 * mb, as, purpose);
    const answers = await Promise.all(Array.from({ length: 7 }, () => big()));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 429, 429, 429]);
    expect(answers.find((r) => r.status === 429)!.json.error).toMatchObject({
      code: "RATE_LIMITED",
      details: { reason: "library_daily_volume", maxBytes: 1000 * mb },
    });
    // What is left can still be used, and nobody else is held back.
    expect((await sign("x.mp3", "audio/mpeg", 30 * mb, who)).status).toBe(200);
    expect((await sign("x.mp4", "video/mp4", 90 * mb, who, "prompt-media")).status).toBe(200);
    expect((await big("minhthu")).status).toBe(200);
    t.advance(24 * 3600_000 + 1000);
    expect((await big()).status).toBe(200);
  });
});
