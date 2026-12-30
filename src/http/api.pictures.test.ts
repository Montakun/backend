import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { eq, like } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** Smaller copies of the pictures in the feed (MON-130). */
let t: TestApi;
let prompt: { id: string; slug: string };
const owner = "11111111-1111-4111-8111-111111111111";
const key = (n: number, ext = "jpg") =>
  `u/${owner}/22222222-2222-4222-8222-${String(n).padStart(12, "0")}.${ext}`;

/** Noise, so that the file has the size of a photo. */
const photo = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#888",
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  });
const store = (k: string, bytes: Uint8Array) => {
  const path = join(t.env.UPLOAD_DIR, k);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
};
const add = async (m: Partial<typeof s.promptMedia.$inferInsert>) =>
  (
    await t.db
      .insert(s.promptMedia)
      .values({
        promptId: prompt.id,
        position: 50 + Math.floor(Math.random() * 1e6),
        kind: "image",
        storageKey: key(1),
        width: 2000,
        height: 1000,
        ...m,
      })
      .returning()
  )[0]!;
const run = async () => (await t.call("POST", "/internal/cron/resize-pictures")).json;
const variants = async (id: string) =>
  (await t.db.select().from(s.promptMedia).where(eq(s.promptMedia.id, id)))[0]!.variants;

beforeAll(async () => {
  t = await createTestApi();
  [prompt] = (await t.db
    .select({ id: s.prompts.id, slug: s.prompts.slug })
    .from(s.prompts)
    .where(eq(s.prompts.serial, 481))) as [typeof prompt];
}, 60_000);
beforeEach(async () => {
  await t.db.delete(s.promptMedia).where(like(s.promptMedia.storageKey, "u/%"));
});

it("makes smaller WebP copies once, and the API lists them", async () => {
  store(key(1), await photo(2000, 1000).jpeg().toBuffer());
  const m = await add({ position: 9 });
  expect(await run()).toMatchObject({ processed: 1, details: { skipped: 0, failed: 0, left: 0 } });
  const media = (await t.get(`/prompts/${prompt.slug}`)).json.mediaAll.at(-1);
  expect(media.id).toBe(m.id);
  expect(media.resized.map((r: { width: number }) => r.width)).toEqual([480, 960, 1600]);
  for (const r of media.resized) {
    const res = await t.app.request(r.src);
    const { format, width, height } = await sharp(await res.arrayBuffer()).metadata();
    expect([format, width, height]).toEqual(["webp", r.width, r.width / 2]);
  }
  const before = await variants(m.id);
  expect(await run()).toMatchObject({ processed: 0 });
  expect(await variants(m.id)).toEqual(before);
}, 30_000);

it("uses the poster of a video, and leaves alone what is not our file", async () => {
  store(key(2), await photo(600, 900).jpeg().toBuffer());
  const video = { kind: "video" as const, mime: "video/mp4" };
  const withPoster = await add({ ...video, storageKey: key(3, "mp4"), posterKey: key(2) });
  const without = await add({ ...video, storageKey: key(4, "mp4") });
  expect(await run()).toMatchObject({ processed: 1, details: { failed: 0 } });
  expect(Object.keys(await variants(withPoster.id))).toEqual(["480"]);
  expect(await variants(without.id)).toEqual({});
  const seed = await t.db.select().from(s.promptMedia).where(like(s.promptMedia.storageKey, "/%"));
  expect(seed.length).toBeGreaterThan(0);
  expect(seed.every((m) => Object.keys(m.variants).length === 0)).toBe(true);
}, 30_000);

it("goes on after a file it cannot get, and tries that one again", async () => {
  const lost = await add({ storageKey: key(5) });
  store(key(6), new TextEncoder().encode("not a picture"));
  const broken = await add({ storageKey: key(6) });
  expect(await run()).toMatchObject({ processed: 0, details: { skipped: 1, failed: 1 } });
  expect(await variants(broken.id)).toEqual({ skipped: "unreadable" });
  store(key(5), await photo(1000, 1000).png().toBuffer());
  expect(await run()).toMatchObject({ processed: 1, details: { failed: 0 } });
  expect(Object.keys(await variants(lost.id))).toEqual(["480", "960"]);
}, 30_000);
