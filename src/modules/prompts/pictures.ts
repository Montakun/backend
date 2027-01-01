import { randomUUID } from "node:crypto";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { schema as s } from "../../db";
import type { AppDeps } from "../../http/types";
import { objectKey, readAtMost } from "../../storage";
import type { JobResult } from "../credit";

/** Widths of the smaller copies: a card in the feed, a phone screen, and a large screen. */
export const PICTURE_WIDTHS = [480, 960, 1600] as const;
/** Uploads are at most 20 MB (storage/limits.ts). */
const MAX_BYTES = 25 * 1024 * 1024;
/** The scheduler waits 110 s for the answer; one picture takes a second or two. */
const TIME_BUDGET_MS = 75_000;
const WEBP = "image/webp";

type MediaRow = typeof s.promptMedia.$inferSelect;

/** A video is shown by its poster until somebody plays it. */
const pictureKey = (m: Pick<MediaRow, "kind" | "storageKey" | "posterKey">) =>
  m.kind === "video" ? m.posterKey : m.storageKey;

/** What `variants` holds: a storage key per width, or why there are no smaller copies. */
export type Variants = Record<string, string>;

export const resizedCopies = (variants: Variants) =>
  PICTURE_WIDTHS.flatMap((width) =>
    variants[width] ? [{ width: width as number, key: variants[width] }] : [],
  );

async function read({ storage }: AppDeps, key: string): Promise<Uint8Array> {
  let bytes: Uint8Array | null;
  if (storage.local) bytes = await storage.local.read(key);
  else {
    const res = await fetch(storage.publicUrl(key), { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    bytes = await readAtMost(res.body, MAX_BYTES);
  }
  if (!bytes) throw new Error("missing or too large");
  return bytes;
}

/** Smaller WebP copies of one picture, or the reason why it is better shown as it is. */
export async function shrink(
  bytes: Uint8Array,
): Promise<{ copies: { width: number; bytes: Uint8Array }[] } | { skipped: string }> {
  const { default: sharp } = await import("sharp");
  const open = () => sharp(bytes, { animated: false, limitInputPixels: 100_000_000 });
  try {
    const { pages, width, height, orientation } = await open().metadata();
    if ((pages ?? 1) > 1) return { skipped: "animated" };
    // Phones store some photos lying on their side, with a note to turn them.
    const shown = (orientation ?? 1) >= 5 ? height : width;
    const copies: { width: number; bytes: Uint8Array }[] = [];
    for (const to of PICTURE_WIDTHS) {
      if (shown <= to) break;
      const out = await open().rotate().resize({ width: to }).webp({ quality: 78 }).toBuffer();
      if (out.length < bytes.length) copies.push({ width: to, bytes: new Uint8Array(out) });
    }
    return copies.length ? { copies } : { skipped: "small" };
  } catch (err) {
    console.warn("picture not resized", err instanceof Error ? err.message : err);
    return { skipped: "unreadable" };
  }
}

/**
 * Cron job resize-pictures: makes the smaller copies that prompt pictures do not have yet (MON-130).
 * Also runs for one prompt right after it was posted. One picture at a time: the server is small.
 */
export async function resizePictures(deps: AppDeps, promptId?: string): Promise<JobResult> {
  const { db, storage } = deps;
  const started = Date.now();
  const failed: string[] = [];
  let processed = 0;
  let skipped = 0;
  // Only our own files: seed pictures and links to other sites stay as they are.
  const mine = or(
    and(
      inArray(s.promptMedia.kind, ["image", "screenshot"]),
      like(s.promptMedia.storageKey, "u/%"),
    ),
    and(eq(s.promptMedia.kind, "video"), like(s.promptMedia.posterKey, "u/%")),
  );
  const rows = await db
    .select()
    .from(s.promptMedia)
    .where(
      and(
        mine,
        sql`${s.promptMedia.variants} = '{}'::jsonb`,
        promptId ? eq(s.promptMedia.promptId, promptId) : undefined,
      ),
    )
    // Newest first: those are on top of the feed.
    .orderBy(sql`${s.promptMedia.createdAt} desc`)
    .limit(500);
  for (const m of rows) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    try {
      const key = pictureKey(m)!;
      const made = await shrink(await read(deps, key));
      const variants: Variants = {};
      if ("skipped" in made) {
        variants.skipped = made.skipped;
        skipped++;
      } else {
        const owner = key.split("/")[1]!;
        for (const { width, bytes } of made.copies) {
          variants[width] = objectKey(owner, randomUUID(), "copy", WEBP);
          await storage.put(variants[width], WEBP, bytes);
        }
        processed++;
      }
      await db.update(s.promptMedia).set({ variants }).where(eq(s.promptMedia.id, m.id));
    } catch (err) {
      // The file could not be read or stored just now: the next run tries again.
      failed.push(m.id);
      console.error("resize-pictures", m.id, err instanceof Error ? err.message : err);
    }
  }
  const left = rows.length - processed - skipped - failed.length;
  return { job: "resize-pictures", processed, details: { skipped, failed: failed.length, left } };
}
