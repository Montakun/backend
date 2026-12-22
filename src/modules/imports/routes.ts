import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { body, noStore } from "../../http/helpers";
import { ApiError, type AppEnv, type Ctx } from "../../http/types";
import {
  checkPrompts,
  checkPromptsSchema,
  checkSchema,
  importPrompts,
  importPromptsSchema,
  knownItems,
  missingVideos,
  replaceMedia,
  replaceMediaSchema,
  signImportUploads,
  uploadsSchema,
} from "./service";

/**
 * Pipeline auth: Authorization: Bearer IMPORT_TOKEN. Without a token, import works only in dev
 * sign-in mode on a machine that is not deployed (local, tests).
 */
function requireImporter(c: Ctx) {
  const { env } = c.get("deps");
  const secret = env.IMPORT_TOKEN;
  if (!secret) {
    if (env.AUTH_MODE === "dev" && !env.deployed) return;
    throw new ApiError(401, "UNAUTHENTICATED", "IMPORT_TOKEN is not configured");
  }
  const got = /^Bearer\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    throw new ApiError(401, "UNAUTHENTICATED", "Bad import token");
}

/** /api/internal/import/*: used by Montakun/crawl-tools, never by browsers. */
export const importRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireImporter(c);
    noStore(c);
    await next();
  })
  /** POST /check: which of these posts are already in (by URL or by prompt text). */
  .post("/check", async (c) => c.json(await knownItems(c.get("deps"), await body(c, checkSchema))))
  /** POST /uploads: presigned PUTs owned by the curator account. */
  .post("/uploads", async (c) =>
    c.json(await signImportUploads(c.get("deps"), await body(c, uploadsSchema))),
  )
  /** POST /check-prompts: system LLM verdict (and an image for image prompts), nothing saved. */
  .post("/check-prompts", async (c) =>
    c.json(await checkPrompts(c.get("deps"), await body(c, checkPromptsSchema))),
  )
  /** GET /missing-videos: video tickets that only have a preview picture. */
  .get("/missing-videos", async (c) => c.json(await missingVideos(c.get("deps"))))
  /** POST /media: replace the files of one imported ticket (found by its source URL). */
  .post("/media", async (c) =>
    c.json(await replaceMedia(c.get("deps"), await body(c, replaceMediaSchema))),
  )
  /** POST /prompts: create and publish; duplicates are reported, not errors. */
  .post("/prompts", async (c) =>
    c.json(await importPrompts(c.get("deps"), await body(c, importPromptsSchema))),
  );
