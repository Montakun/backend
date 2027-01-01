import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { body, noStore, requireUser } from "../../http/helpers";
import { limitRequest } from "../../http/limits";
import { ApiError, type AppEnv, type Ctx } from "../../http/types";
import {
  checkUploadFor,
  LIBRARY_BYTES_PER_DAY,
  objectKey,
  readAtMost,
  sniffMatches,
  UPLOAD_PURPOSES,
} from "../../storage";

const keyFromPath = (c: Ctx) => {
  const i = c.req.path.indexOf("/uploads/local/");
  try {
    return decodeURIComponent(c.req.path.slice(i + "/uploads/local/".length));
  } catch {
    throw new ApiError(404, "NOT_FOUND", "No such file");
  }
};

/** Type of a finished file: uploaded through a signed URL, a saved clip, or a smaller picture. */
async function storedMime(db: Db, key: string): Promise<string | null> {
  const [upload] = await db
    .select({ mime: s.uploads.mime })
    .from(s.uploads)
    .where(and(eq(s.uploads.key, key), eq(s.uploads.status, "uploaded")));
  if (upload) return upload.mime;
  const [asset] = await db
    .select({ mime: s.assets.mime })
    .from(s.assets)
    .where(and(eq(s.assets.storageKey, key), eq(s.assets.status, "ready")));
  if (asset) return asset.mime;
  const [copy] = await db
    .select({ id: s.promptMedia.id })
    .from(s.promptMedia)
    .where(
      sql`exists (select 1 from jsonb_each_text(${s.promptMedia.variants}) v where v.value = ${key})`,
    )
    .limit(1);
  return copy ? "image/webp" : null;
}

const DAY_MS = 86_400_000;

/**
 * Refuses a library file that takes the person over LIBRARY_BYTES_PER_DAY. Counts every link we
 * signed, used or not, because each of them can still be used. Run it in the transaction that stores
 * the upload: the lock makes requests sent together wait for each other.
 */
async function checkLibraryVolume(tx: Db, ownerId: string, size: number, now: Date) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`library:${ownerId}`}))`);
  const u = s.uploads;
  const [sent] = await tx
    .select({ bytes: sql`coalesce(sum(${u.size}), 0)`.mapWith(Number) })
    .from(u)
    .where(
      and(
        eq(u.ownerId, ownerId),
        eq(u.purpose, "library"),
        gt(u.createdAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  if (sent!.bytes + size > LIBRARY_BYTES_PER_DAY)
    throw new ApiError(429, "RATE_LIMITED", "Too much uploaded to the library in one day", {
      reason: "library_daily_volume",
      maxBytes: LIBRARY_BYTES_PER_DAY,
      leftBytes: Math.max(0, LIBRARY_BYTES_PER_DAY - sent!.bytes),
    });
}

function localStorage(c: Ctx) {
  const local = c.get("deps").storage.local;
  if (!local) throw new ApiError(404, "NOT_FOUND", "Local storage is off (files go to R2)");
  return local;
}

export const uploadRoutes = new Hono<AppEnv>()
  /**
   * POST /api/uploads: checks type and size against core LIMITS before signing anything,
   * then returns a presigned PUT (R2) or a signed local URL.
   */
  .post("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    const deps = c.get("deps");
    const input = await body(
      c,
      z.object({
        fileName: z.string().trim().min(1).max(200),
        mime: z.string().trim().toLowerCase().max(100),
        size: z.number().int().positive(),
        purpose: z.enum(UPLOAD_PURPOSES),
      }),
    );
    const check = checkUploadFor(input.purpose, input.mime, input.size);
    if (!check.ok) {
      if (check.code === "FILE_TOO_LARGE")
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", "File is too large", {
          maxBytes: check.maxBytes,
        });
      throw new ApiError(400, "BAD_REQUEST", `Files of type ${input.mime} are not allowed`);
    }
    await limitRequest(c, "upload", user);
    const key = objectKey(user.id, randomUUID(), input.fileName, input.mime);
    await deps.db.transaction(async (tx) => {
      const db = tx as unknown as Db;
      if (input.purpose === "library")
        await checkLibraryVolume(db, user.id, input.size, deps.now());
      await db.insert(s.uploads).values({
        key,
        ownerId: user.id,
        purpose: input.purpose,
        mime: input.mime,
        size: input.size,
        fileName: input.fileName,
        createdAt: deps.now(),
      });
    });
    const signed = await deps.storage.presignPut(key, input.mime, input.size);
    return c.json({
      key,
      uploadUrl: signed.uploadUrl,
      method: "PUT" as const,
      headers: signed.headers,
      publicUrl: deps.storage.publicUrl(key),
      expiresIn: signed.expiresIn,
    });
  })
  /** PUT /api/uploads/local/<key>?exp&sig: the browser sends the bytes (local mode only). */
  .put("/local/*", async (c) => {
    const local = localStorage(c);
    const deps = c.get("deps");
    const key = keyFromPath(c);
    const [u] = await deps.db.select().from(s.uploads).where(eq(s.uploads.key, key));
    if (!u || !local.verify(key, c.req.query("exp"), c.req.query("sig"), u.mime, u.size))
      throw new ApiError(403, "FORBIDDEN", "Upload link is invalid or expired");
    // One write per signed key: a leaked or replayed link cannot swap a file already in use.
    if (u.status === "uploaded")
      throw new ApiError(409, "CONFLICT", "This file is already uploaded");
    const declared = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > u.size)
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "More bytes than signed for");
    const bytes = await readAtMost(c.req.raw.body, u.size);
    if (!bytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "More bytes than signed for");
    if (bytes.length !== u.size)
      throw new ApiError(400, "BAD_REQUEST", `Expected ${u.size} bytes, got ${bytes.length}`);
    if (!sniffMatches(u.mime, bytes))
      throw new ApiError(400, "BAD_REQUEST", `The file is not a ${u.mime}`);
    await local.write(key, bytes);
    await deps.db
      .update(s.uploads)
      .set({ status: "uploaded", uploadedAt: deps.now() })
      .where(eq(s.uploads.key, key));
    return c.body(null, 204);
  })
  /** GET /api/uploads/local/<key>: served with the stored type, never the client's. */
  .get("/local/*", async (c) => {
    const local = localStorage(c);
    const key = keyFromPath(c);
    const mime = await storedMime(c.get("deps").db, key);
    const bytes = mime ? await local.read(key) : null;
    if (!mime || !bytes) throw new ApiError(404, "NOT_FOUND", "No such file");
    const inline = mime.startsWith("image/") || mime.startsWith("video/");
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": mime,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Disposition": inline ? "inline" : `attachment; filename="${key.split("/").pop()}"`,
    });
  });
