import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { schema as s } from "../../db";
import { decodeCursor, pageQuery, toPage } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { libraryKind } from "../../storage";

type Asset = typeof s.assets.$inferSelect;

export function publicAsset(deps: AppDeps, a: Asset) {
  return {
    id: a.id,
    kind: a.kind,
    source: a.source,
    name: a.name,
    mime: a.mime,
    durationSec: a.durationSec,
    width: a.width,
    height: a.height,
    url: deps.storage.publicUrl(a.storageKey),
    thumbnailUrl: a.thumbnailKey ? deps.storage.publicUrl(a.thumbnailKey) : null,
    createdAt: a.createdAt.toISOString(),
  };
}

const side = z.number().int().min(1).max(20_000);

/** What the browser read from the file. The type and size are ours, from the signed upload. */
export const finalizeSchema = z.object({
  key: z.string().min(1).max(300),
  name: z.string().trim().min(1).max(200).optional(),
  durationSec: z
    .number()
    .positive()
    .max(6 * 3600)
    .optional(),
  width: side.optional(),
  height: side.optional(),
  hasAudio: z.boolean().optional(),
  thumbnailKey: z.string().min(1).max(300).optional(),
});
type FinalizeInput = z.infer<typeof finalizeSchema>;

const NEEDS = {
  video: ["durationSec", "width", "height"],
  image: ["width", "height"],
  audio: ["durationSec"],
} as const satisfies Record<string, readonly (keyof FinalizeInput)[]>;

/** The viewer's own library upload, checked to be in storage with the size we signed. */
async function arrivedUpload(deps: AppDeps, user: SessionUser, key: string) {
  const [u] = await deps.db.select().from(s.uploads).where(eq(s.uploads.key, key));
  if (!u || u.ownerId !== user.id || u.purpose !== "library")
    throw new ApiError(400, "BAD_REQUEST", `Unknown upload ${key}`);
  if ((await deps.storage.size(key)) !== u.size)
    throw new ApiError(409, "CONFLICT", `File ${key} has not arrived completely`);
  return u;
}

/**
 * POST /api/assets: turns a finished upload into a library asset. The asset id is the id in the
 * key (u/<owner>/<asset>.<ext>), so sending the same key again returns the same asset.
 */
export async function finalizeUpload(deps: AppDeps, user: SessionUser, input: FinalizeInput) {
  const upload = await arrivedUpload(deps, user, input.key);
  const kind = libraryKind(upload.mime)!;
  const missing = NEEDS[kind].filter((f) => input[f] === undefined);
  if (missing.length)
    throw new ApiError(400, "BAD_REQUEST", `A ${kind} needs ${missing.join(", ")}`, { missing });
  if (input.thumbnailKey) {
    const thumbnail = await arrivedUpload(deps, user, input.thumbnailKey);
    if (libraryKind(thumbnail.mime) !== "image")
      throw new ApiError(400, "BAD_REQUEST", "The thumbnail must be an image");
  }

  const id = /([^/]+)\.[^.]+$/.exec(upload.key)![1]!;
  const [created] = await deps.db
    .insert(s.assets)
    .values({
      id,
      ownerId: user.id,
      kind,
      source: "upload",
      status: "ready",
      name: input.name ?? upload.fileName,
      storageKey: upload.key,
      thumbnailKey: input.thumbnailKey,
      mime: upload.mime,
      sizeBytes: upload.size,
      durationSec: input.durationSec,
      width: input.width,
      height: input.height,
      hasAudio: kind === "audio" ? true : input.hasAudio,
      createdAt: deps.now(),
    })
    .onConflictDoNothing()
    .returning();
  if (created) return { asset: publicAsset(deps, created), created: true };
  const [existing] = await deps.db.select().from(s.assets).where(eq(s.assets.id, id));
  if (!existing || existing.deletedAt)
    throw new ApiError(409, "CONFLICT", "This file was removed from the library");
  return { asset: publicAsset(deps, existing), created: false };
}

export const listQuery = z.object({
  ...pageQuery,
  kind: z.enum(s.assetKind.enumValues).optional(),
});

/** GET /api/assets: the viewer's library, newest first. */
export async function listAssets(deps: AppDeps, user: SessionUser, q: z.infer<typeof listQuery>) {
  const a = s.assets;
  const after = decodeCursor(q.cursor, 2);
  const at = after && new Date(after[0]!);
  if (at && Number.isNaN(at.getTime())) throw new ApiError(400, "BAD_REQUEST", "Invalid cursor");
  const rows = await deps.db
    .select()
    .from(a)
    .where(
      and(
        eq(a.ownerId, user.id),
        eq(a.status, "ready"),
        isNull(a.deletedAt),
        q.kind && eq(a.kind, q.kind),
        at
          ? or(lt(a.createdAt, at), and(eq(a.createdAt, at), lt(a.id, String(after[1]))))
          : undefined,
      ),
    )
    .orderBy(desc(a.createdAt), desc(a.id))
    .limit(q.limit + 1);
  return toPage(
    rows,
    q.limit,
    (r) => [r.createdAt.getTime(), r.id],
    (page) => page.map((r) => publicAsset(deps, r)),
  );
}

const FRAME_MIMES = ["image/png", "image/jpeg", "image/webp"];

/** One of the viewer's own pictures with its bytes, to start a clip from. */
export async function ownPicture(deps: AppDeps, user: SessionUser, id: string) {
  const [asset] = await deps.db.select().from(s.assets).where(eq(s.assets.id, id));
  const mine = asset?.ownerId === user.id && asset.status === "ready" && !asset.deletedAt;
  if (!mine) throw new ApiError(400, "BAD_REQUEST", "No such picture in your library");
  if (!asset.mime || !FRAME_MIMES.includes(asset.mime))
    throw new ApiError(400, "BAD_REQUEST", "Choose a PNG, JPEG or WebP picture");
  const bytes = await deps.storage.read(asset.storageKey);
  if (!bytes) throw new ApiError(409, "CONFLICT", "The picture is missing from storage");
  return { url: deps.storage.publicUrl(asset.storageKey), mime: asset.mime, bytes };
}
