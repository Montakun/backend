import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { schema as s } from "../../db";
import { body, noStore, requireUser } from "../../http/helpers";
import { limitRequest } from "../../http/limits";
import { ApiError, type AppEnv, type Ctx } from "../../http/types";
import { checkUploadFor, objectKey, sniffMatches, UPLOAD_PURPOSES } from "../../storage";

const keyFromPath = (c: Ctx) => {
  const i = c.req.path.indexOf("/uploads/local/");
  try {
    return decodeURIComponent(c.req.path.slice(i + "/uploads/local/".length));
  } catch {
    throw new ApiError(404, "NOT_FOUND", "No such file");
  }
};

/**
 * Reads the request body but stops at `max` bytes, so a chunked body (no Content-Length)
 * cannot make the server buffer more than was signed for. null = too many bytes.
 */
async function readAtMost(req: Request, max: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) {
    out.set(ch, at);
    at += ch.length;
  }
  return out;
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
    await deps.db.insert(s.uploads).values({
      key,
      ownerId: user.id,
      purpose: input.purpose,
      mime: input.mime,
      size: input.size,
      fileName: input.fileName,
      createdAt: deps.now(),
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
    const bytes = await readAtMost(c.req.raw, u.size);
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
    const [u] = await c.get("deps").db.select().from(s.uploads).where(eq(s.uploads.key, key));
    const bytes = u?.status === "uploaded" ? await local.read(key) : null;
    if (!u || !bytes) throw new ApiError(404, "NOT_FOUND", "No such file");
    const inline = u.mime.startsWith("image/") || u.mime.startsWith("video/");
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": u.mime,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Disposition": inline ? "inline" : `attachment; filename="${key.split("/").pop()}"`,
    });
  });
