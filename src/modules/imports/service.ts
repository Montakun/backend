import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { rowsOf, schema as s, type Db } from "../../db";
import { slugify } from "../../db/seed-data";
import { ApiError, type AppDeps } from "../../http/types";
import {
  detectPromptLang,
  LIMITS,
  mediaRequired,
  promptKindSchema,
  promptLangSchema,
} from "../../shared/core";
import { checkUploadFor, objectKey } from "../../storage";
import {
  LLM_INVALID,
  LLM_UNCHECKED,
  publishInTx,
  setMedia,
  setTags,
  type MediaRow,
} from "../prompts/service";
import { indexEmbeddings } from "../ask/service";
import type { VerifyResult } from "../tryrun/ai";
import { githubOwner, SKILL_TYPES, skillTypeIn } from "../prompts/skills";
import { cleanPurpose, type Purpose } from "../../shared/purpose";

/**
 * Content import for the data pipeline (Montakun/crawl-tools): prompts found on Reddit, TikTok,
 * Facebook… are posted under one curator account, with the original post kept in source_* so the
 * page credits its author. The pipeline downloads and processes the media itself, uploads it with
 * presigned PUTs from /uploads, then sends the finished items to /prompts.
 *
 * Duplicates are skipped twice over: by source URL (unique index) and by the sha256 of the
 * normalized prompt text (the same prompt reposted on another platform).
 */

const CURATOR_NAME = "Montakun Curator";
/** The curator handle before the product was renamed (an old IMPORT_AUTHOR_HANDLE may still name it). */
const OLD_CURATOR_HANDLE = "montaku_curator";
const NEW_CURATOR_HANDLE = "montakun_curator";

/** The curator profile; created on first use. */
export async function importAuthor(deps: AppDeps): Promise<{ id: string; handle: string }> {
  const configured = deps.env.IMPORT_AUTHOR_HANDLE;
  const handle = configured === OLD_CURATOR_HANDLE ? NEW_CURATOR_HANDLE : configured;
  const find = async () =>
    (
      await deps.db
        .select({ id: s.profiles.id, handle: s.profiles.handle })
        .from(s.profiles)
        .where(sql`lower(${s.profiles.handle}) = ${handle}`)
    )[0];
  const found = await find();
  if (found) return found;

  const id = await createAuthUser(deps, handle);
  // The on_auth_user_created trigger made a profile with a handle from the name; fix it up.
  await deps.db
    .update(s.profiles)
    .set({
      handle,
      displayName: CURATOR_NAME,
      bio: "Prompts collected from public posts. Each prompt links to its original author.",
    })
    .where(eq(s.profiles.id, id));
  const made = await find();
  if (!made) throw new ApiError(500, "INTERNAL", "Could not create the curator account");
  return made;
}

async function createAuthUser(deps: AppDeps, handle: string): Promise<string> {
  const email = `${handle}@curator.montakun.invalid`;
  const meta = { full_name: CURATOR_NAME };
  const { env } = deps;
  if (deps.auth.mode === "supabase") {
    // Supabase Auth owns auth.users: create the account through its admin API.
    if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.NEXT_PUBLIC_SUPABASE_URL)
      throw new ApiError(
        500,
        "INTERNAL",
        `No profile @${handle}: set SUPABASE_SERVICE_ROLE_KEY, or create that account and set IMPORT_AUTHOR_HANDLE`,
      );
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "")}/auth/v1/admin/users`,
      {
        method: "POST",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email, email_confirm: true, user_metadata: meta }),
      },
    );
    const body = (await res.json().catch(() => ({}))) as { id?: string; msg?: string };
    if (!res.ok || !body.id)
      throw new ApiError(
        500,
        "INTERNAL",
        `Supabase refused the curator account: ${body.msg ?? res.status}`,
      );
    return body.id;
  }
  const id = randomUUID();
  await deps.db.execute(
    sql`insert into auth.users (id, email, raw_user_meta_data) values (${id}, ${email}, ${JSON.stringify(meta)}::jsonb)`,
  );
  return id;
}

// ---------------------------------------------------------------------------
// Which items are already in?
// ---------------------------------------------------------------------------
const httpUrl = z
  .url()
  .max(1000)
  .refine((u) => /^https?:\/\//.test(u), "http(s) only");
const hash = z.string().regex(/^[0-9a-f]{64}$/);

export const checkSchema = z.object({
  items: z
    .array(z.object({ sourceUrl: httpUrl, contentHash: hash.optional() }))
    .min(1)
    .max(500),
});

/** Source URLs that are already imported, or whose prompt text already exists. */
export async function knownItems(deps: AppDeps, input: z.infer<typeof checkSchema>) {
  const urls = input.items.map((i) => i.sourceUrl);
  const hashes = input.items.flatMap((i) => (i.contentHash ? [i.contentHash] : []));
  const rows = await deps.db
    .select({ url: s.prompts.sourceUrl, hash: s.prompts.contentHash })
    .from(s.prompts)
    .where(
      or(
        inArray(s.prompts.sourceUrl, urls),
        hashes.length
          ? and(isNotNull(s.prompts.contentHash), inArray(s.prompts.contentHash, hashes))
          : undefined,
      ),
    );
  const urlSet = new Set(rows.map((r) => r.url));
  const hashSet = new Set(rows.map((r) => r.hash));
  return {
    known: input.items
      .filter((i) => urlSet.has(i.sourceUrl) || (i.contentHash && hashSet.has(i.contentHash)))
      .map((i) => ({
        sourceUrl: i.sourceUrl,
        reason: urlSet.has(i.sourceUrl) ? ("url" as const) : ("content" as const),
      })),
  };
}

// ---------------------------------------------------------------------------
// Presigned uploads for the curator
// ---------------------------------------------------------------------------
export const uploadsSchema = z.object({
  files: z
    .array(
      z.object({
        fileName: z.string().trim().min(1).max(200),
        mime: z.string().trim().toLowerCase().max(100),
        size: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(50),
});

export async function signImportUploads(deps: AppDeps, input: z.infer<typeof uploadsSchema>) {
  const author = await importAuthor(deps);
  const out = [];
  for (const f of input.files) {
    const check = checkUploadFor("prompt-media", f.mime, f.size);
    if (!check.ok)
      throw new ApiError(
        check.code === "FILE_TOO_LARGE" ? 413 : 400,
        check.code === "FILE_TOO_LARGE" ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
        `${f.fileName}: ${check.code}`,
      );
    const key = objectKey(author.id, randomUUID(), f.fileName, f.mime);
    await deps.db.insert(s.uploads).values({
      key,
      ownerId: author.id,
      purpose: "prompt-media",
      mime: f.mime,
      size: f.size,
      fileName: f.fileName,
      createdAt: deps.now(),
    });
    const signed = await deps.storage.presignPut(key, f.mime, f.size);
    out.push({
      key,
      uploadUrl: signed.uploadUrl,
      method: "PUT" as const,
      headers: signed.headers,
      publicUrl: deps.storage.publicUrl(key),
    });
  }
  return { files: out };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------
const mediaSchema = z.object({
  key: z.string().min(1).max(300),
  kind: z.enum(["image", "video", "screenshot"]),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive(),
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000),
  durationS: z.number().positive().max(LIMITS.videoMaxSeconds).optional(),
  posterKey: z.string().min(1).max(300).optional(),
  phash: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  blurhash: z.string().min(6).max(100).optional(),
});

export const importItemSchema = z.object({
  source: z.object({
    platform: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_-]{2,30}$/),
    url: httpUrl,
    author: z.string().trim().max(100).optional(),
    postedAt: z.iso.datetime({ offset: true }).optional(),
  }),
  contentHash: hash,
  kind: promptKindSchema,
  title: z.string().trim().min(1).max(200),
  promptText: z.string().trim().min(1).max(LIMITS.promptMaxChars),
  negativePrompt: z.string().max(LIMITS.promptMaxChars).optional(),
  lang: promptLangSchema.optional(),
  model: z.string().trim().min(1).max(80),
  params: z
    .record(z.string().min(1).max(60), z.union([z.string().max(500), z.number()]))
    .refine((o) => Object.keys(o).length <= 40, "At most 40 params")
    .default({}),
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
  skills: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(80),
        type: z.enum(SKILL_TYPES).default("other"),
        url: httpUrl.optional(),
        /** Optional facts from the crawler, filled in when the skill has none yet. */
        description: z.string().trim().max(2000).optional(),
        author: z.string().trim().min(1).max(80).optional(),
        authorUrl: httpUrl.optional(),
        stars: z.number().int().min(0).max(100_000_000).optional(),
        license: z.string().trim().min(1).max(64).optional(),
      }),
    )
    .max(10)
    .default([]),
  /** Image and video prompts need at least one file; app / agent prompts may be text only. */
  media: z.array(mediaSchema).max(LIMITS.mediaPerPrompt).default([]),
  /** published: goes live after the automatic check; pending_review: waits in the moderation queue. */
  status: z.enum(["published", "pending_review"]).default("published"),
  /**
   * The verdict /check-prompts gave this very text a moment ago (the pipeline asks before it uploads
   * anything), so the LLM does not read it twice.
   */
  check: z
    .object({
      verdict: z.literal("valid"),
      reasons: z.array(z.string().max(500)).max(5).default([]),
      summary: z.string().max(1000).default(""),
      purpose: z
        .object({ en: z.string().max(500), vi: z.string().max(500) })
        .partial()
        .optional(),
    })
    .optional(),
});
export const importPromptsSchema = z.object({
  items: z
    .array(
      importItemSchema.refine((i) => i.media.length > 0 || !mediaRequired(i.kind), {
        message: "Image and video prompts need at least one file",
        path: ["media"],
      }),
    )
    .min(1)
    .max(50),
});
export type ImportItem = z.infer<typeof importItemSchema>;

export type ImportResult =
  | {
      sourceUrl: string;
      result: "created";
      id: string;
      slug: string;
      status: string;
      check?: { verdict: VerifyResult["verdict"] | "error"; reasons: string[] };
    }
  | { sourceUrl: string; result: "duplicate"; reason: "url" | "content" }
  | { sourceUrl: string; result: "error"; message: string };

export async function importPrompts(deps: AppDeps, input: z.infer<typeof importPromptsSchema>) {
  const author = await importAuthor(deps);
  const results: ImportResult[] = [];
  for (const item of input.items) {
    try {
      results.push(await importOne(deps, author.id, item));
    } catch (err) {
      results.push({
        sourceUrl: item.source.url,
        result: "error",
        message: err instanceof ApiError ? err.message : "Could not import",
      });
      if (!(err instanceof ApiError)) console.error("import failed", item.source.url, err);
    }
  }
  if (results.some((r) => r.result === "created" && r.status === "published")) await indexNew(deps);
  return {
    created: results.filter((r) => r.result === "created").length,
    duplicates: results.filter((r) => r.result === "duplicate").length,
    errors: results.filter((r) => r.result === "error").length,
    results,
  };
}

/**
 * Makes the new prompts and skills findable by the assistant right away: the hourly cron often
 * runs hours late. One batch only, to keep the request short. The prompts are already saved, so
 * a failure here is only logged and the cron job "embed" picks them up later.
 */
async function indexNew(deps: AppDeps) {
  if (deps.ai.quotaExhausted?.()) return;
  try {
    await indexEmbeddings(deps, { budgetMs: 0 });
  } catch (err) {
    console.error("import embed failed", err instanceof Error ? err.message : err);
  }
}

/** Every file (and poster) must be a curator upload signed by /uploads, with matching type/size. */
async function checkFiles(deps: AppDeps, authorId: string, media: ImportItem["media"]) {
  const keys = media.flatMap((m) => (m.posterKey ? [m.key, m.posterKey] : [m.key]));
  if (new Set(keys).size !== keys.length)
    throw new ApiError(400, "BAD_REQUEST", "The same file appears twice");
  const ups = await deps.db.select().from(s.uploads).where(inArray(s.uploads.key, keys));
  const byKey = new Map(ups.map((u) => [u.key, u]));
  for (const m of media) {
    const u = byKey.get(m.key);
    if (!u || u.ownerId !== authorId)
      throw new ApiError(400, "BAD_REQUEST", `Unknown upload ${m.key}`);
    if (deps.storage.kind === "local" && u.status !== "uploaded")
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} was not uploaded`);
    if (u.mime !== m.mime || u.size !== m.size)
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} does not match its upload`);
    if ((m.kind === "video") !== m.mime.startsWith("video/"))
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} is not a ${m.kind}`);
    const poster = m.posterKey ? byKey.get(m.posterKey) : undefined;
    if (
      m.posterKey &&
      (!poster || poster.ownerId !== authorId || !poster.mime.startsWith("image/"))
    )
      throw new ApiError(400, "BAD_REQUEST", `Unknown poster ${m.posterKey}`);
  }
}

async function importOne(deps: AppDeps, authorId: string, item: ImportItem): Promise<ImportResult> {
  const sourceUrl = item.source.url;
  const { known } = await knownItems(deps, {
    items: [{ sourceUrl, contentHash: item.contentHash }],
  });
  if (known[0]) return { sourceUrl, result: "duplicate", reason: known[0].reason };

  await checkFiles(deps, authorId, item.media);

  // The system LLM reads the prompt first (outside the transaction: it can take seconds).
  // Only "valid" goes live. "invalid" (not a real prompt, wrong kind, not allowed) waits in the
  // review queue; so does a prompt the LLM could not judge, until recheck-prompts asks again.
  const check: Check | null = !deps.env.IMPORT_VERIFY
    ? null
    : item.check
      ? { ...item.check, latencyMs: 0 }
      : await verifyItem(deps, item);

  const now = deps.now();
  const created = await deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [next] = await rowsOf<{ serial: string | number }>(
      db,
      sql`select nextval('ticket_serial_seq') as serial`,
    );
    const serial = Number(next!.serial);
    const slug = `${slugify(item.title) || "ticket"}-${serial}`;
    const inserted = await db
      .insert(s.prompts)
      .values({
        serial,
        slug,
        authorId,
        kind: item.kind,
        title: item.title,
        promptText: item.promptText,
        negativePrompt: item.negativePrompt ?? null,
        lang: item.lang ?? detectPromptLang(item.promptText || item.title),
        model: item.model,
        purpose: check?.verdict === "valid" ? cleanPurpose(check.purpose ?? {}) : {},
        params: item.params,
        seed: item.seed ?? null,
        // The original author never granted CC BY: the page links back to them instead.
        license: "custom",
        status: "draft",
        sourcePlatform: item.source.platform,
        sourceUrl,
        sourceAuthor: item.source.author ?? null,
        sourcePostedAt: item.source.postedAt ? new Date(item.source.postedAt) : null,
        contentHash: item.contentHash,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: s.prompts.id });
    // Lost a race with another run importing the same post.
    if (!inserted[0]) return { sourceUrl, result: "duplicate" as const, reason: "url" as const };
    const id = inserted[0].id;
    await setTags(db, id, item.tags);
    await linkSkills(deps, db, id, authorId, item.skills);
    await setMedia(db, id, item.media satisfies MediaRow[]);
    let status: string = await publishInTx(deps, db, id, now);
    const flags = [
      ...(item.status === "pending_review" ? ["import:review"] : []),
      ...(check?.verdict === "invalid" ? [LLM_INVALID] : []),
      ...(check?.verdict === "error" ? [LLM_UNCHECKED] : []),
    ];
    if (flags.length && status === "published") {
      await db
        .update(s.prompts)
        .set({ status: "pending_review", publishedAt: null, moderationFlags: flags })
        .where(eq(s.prompts.id, id));
      status = "pending_review";
    }
    return { sourceUrl, result: "created" as const, id, slug, status };
  });
  if (created.result !== "created" || !check) return created;
  const [p] = await deps.db
    .select({ updatedAt: s.prompts.updatedAt })
    .from(s.prompts)
    .where(eq(s.prompts.id, created.id));
  await deps.db.insert(s.promptVerifications).values({
    promptId: created.id,
    requestedBy: authorId,
    verdict: check.verdict,
    reasons: check.reasons,
    summary: check.summary,
    model: deps.ai.verifier.model,
    promptUpdatedAt: p!.updatedAt,
    latencyMs: check.latencyMs,
    createdAt: deps.now(),
  });
  return { ...created, check: { verdict: check.verdict, reasons: check.reasons } };
}

// ---------------------------------------------------------------------------
// Video tickets that went in with a preview picture only
// ---------------------------------------------------------------------------
/** Imported video tickets without a video file, newest first: the pipeline downloads them again. */
export async function missingVideos(deps: AppDeps) {
  const author = await importAuthor(deps);
  const rows = await deps.db
    .select({ sourceUrl: s.prompts.sourceUrl, title: s.prompts.title })
    .from(s.prompts)
    .where(
      and(
        eq(s.prompts.authorId, author.id),
        eq(s.prompts.kind, "video"),
        inArray(s.prompts.status, ["published", "pending_review"]),
        isNull(s.prompts.deletedAt),
        isNotNull(s.prompts.sourceUrl),
        sql`not exists (select 1 from prompt_media m where m.prompt_id = ${s.prompts.id} and m.kind = 'video')`,
      ),
    )
    .orderBy(desc(s.prompts.createdAt))
    .limit(500);
  return { items: rows };
}

export const replaceMediaSchema = z.object({
  sourceUrl: httpUrl,
  media: z.array(mediaSchema).min(1).max(LIMITS.mediaPerPrompt),
});

/**
 * Swaps the files of an imported ticket (preview picture -> the real video). The new files go
 * through the automatic check like any other; a ticket that waits for review keeps waiting.
 */
export async function replaceMedia(deps: AppDeps, input: z.infer<typeof replaceMediaSchema>) {
  const author = await importAuthor(deps);
  const [p] = await deps.db
    .select()
    .from(s.prompts)
    .where(and(eq(s.prompts.sourceUrl, input.sourceUrl), eq(s.prompts.authorId, author.id)));
  if (!p || p.deletedAt || (p.status !== "published" && p.status !== "pending_review"))
    throw new ApiError(404, "NOT_FOUND", "No such imported ticket");
  await checkFiles(deps, author.id, input.media);
  const status = await deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await setMedia(db, p.id, input.media satisfies MediaRow[]);
    const checked = await publishInTx(deps, db, p.id, deps.now());
    if (p.status === "published") return checked;
    const [after] = await db
      .select({ flags: s.prompts.moderationFlags })
      .from(s.prompts)
      .where(eq(s.prompts.id, p.id));
    await db
      .update(s.prompts)
      .set({
        status: "pending_review",
        publishedAt: p.publishedAt,
        moderationFlags: [...new Set([...p.moderationFlags, ...after!.flags])],
      })
      .where(eq(s.prompts.id, p.id));
    return "pending_review" as const;
  });
  return { id: p.id, slug: p.slug, status };
}

type Check = {
  verdict: VerifyResult["verdict"] | "error";
  reasons: string[];
  summary: string;
  purpose?: Purpose;
  latencyMs: number;
  /** Why the checker failed (verdict "error"), for /check-prompts. */
  error?: string;
};

/** The system LLM's verdict on one prompt; a checker failure is "error". */
async function verifyItem(
  deps: AppDeps,
  item: Pick<
    ImportItem,
    "kind" | "lang" | "title" | "promptText" | "negativePrompt" | "model" | "tags"
  >,
): Promise<Check> {
  const started = Date.now();
  try {
    const r = await deps.ai.verifier.verify({
      kind: item.kind,
      lang: item.lang ?? detectPromptLang(item.promptText || item.title),
      title: item.title,
      promptText: item.promptText,
      negativePrompt: item.negativePrompt ?? null,
      model: item.model,
      tags: item.tags,
    });
    return { ...r, latencyMs: Date.now() - started };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("import verify failed", message);
    return {
      verdict: "error",
      reasons: [],
      summary: "",
      latencyMs: Date.now() - started,
      error: message.slice(0, 200),
    };
  }
}

// ---------------------------------------------------------------------------
// POST /check-prompts: try prompts with the system models before importing them
// ---------------------------------------------------------------------------
export const checkPromptsSchema = z.object({
  items: z
    .array(
      importItemSchema
        .pick({
          kind: true,
          lang: true,
          title: true,
          promptText: true,
          negativePrompt: true,
          model: true,
          tags: true,
          seed: true,
        })
        .extend({
          ref: z.string().trim().min(1).max(500),
          /** Also render it with the system image model (image prompts only). */
          generate: z.boolean().default(false),
        }),
    )
    .min(1)
    .max(25),
});

/**
 * For the pipeline's spot checks: the LLM verdict for each prompt, and for image prompts with
 * `generate`, a picture from the system image model (the one "Try it" uses), stored with
 * the curator's files so the result can be opened by URL. Nothing is written to prompts.
 */
export async function checkPrompts(deps: AppDeps, input: z.infer<typeof checkPromptsSchema>) {
  const curator = await importAuthor(deps);
  const results = [];
  for (const item of input.items) {
    const check = await verifyItem(deps, item);
    const out: Record<string, unknown> = {
      ref: item.ref,
      verdict: check.verdict,
      reasons: check.reasons,
      summary: check.summary,
      ...(check.purpose ? { purpose: check.purpose } : {}),
      ...(check.error ? { checkError: check.error } : {}),
    };
    if (item.generate && item.kind === "image") {
      try {
        const img = await deps.ai.image.generate({
          prompt: item.promptText,
          negativePrompt: item.negativePrompt,
          seed: item.seed,
        });
        const bytes = Buffer.from(img.base64, "base64");
        const ext = img.mime === "image/svg+xml" ? "svg" : "jpg";
        const key = objectKey(curator.id, randomUUID(), `check.${ext}`, img.mime);
        await putObject(deps, key, img.mime, bytes);
        out.image = { model: deps.ai.image.model, url: deps.storage.publicUrl(key) };
      } catch (err) {
        out.imageError = err instanceof Error ? err.message.slice(0, 200) : "failed";
      }
    }
    results.push(out);
  }
  return { results };
}

async function putObject(deps: AppDeps, key: string, mime: string, bytes: Uint8Array) {
  if (deps.storage.local) return deps.storage.local.write(key, bytes);
  const put = await deps.storage.presignPut(key, mime, bytes.byteLength);
  const res = await fetch(put.uploadUrl, { method: "PUT", headers: put.headers, body: bytes });
  if (!res.ok) throw new Error(`storage refused the file (${res.status})`);
}

/** Skills by URL, then by name (case-insensitive); unknown ones are created by the curator. */
async function linkSkills(
  deps: AppDeps,
  db: Db,
  promptId: string,
  authorId: string,
  skills: ImportItem["skills"],
) {
  const ids = new Set<string>();
  for (const k of skills) {
    const [hit] = await db
      .select({
        id: s.skills.id,
        description: s.skills.description,
        authorName: s.skills.authorName,
      })
      .from(s.skills)
      .where(
        k.url
          ? or(eq(s.skills.url, k.url), sql`lower(${s.skills.name}) = lower(${k.name})`)
          : sql`lower(${s.skills.name}) = lower(${k.name})`,
      )
      .limit(1);
    if (hit) {
      ids.add(hit.id);
      const fill = {
        ...(!hit.description && k.description ? { description: k.description } : {}),
        ...(!hit.authorName && k.author
          ? { authorName: k.author, authorUrl: k.authorUrl ?? null }
          : {}),
        ...(k.stars !== undefined ? { sourceStars: k.stars } : {}),
        ...(k.license ? { sourceLicense: k.license } : {}),
      };
      if (Object.keys(fill).length)
        await db.update(s.skills).set(fill).where(eq(s.skills.id, hit.id));
      continue;
    }
    const base = slugify(k.name) || "skill";
    let slug = base;
    for (let n = 2; ; n++) {
      const [taken] = await db
        .select({ id: s.skills.id })
        .from(s.skills)
        .where(eq(s.skills.slug, slug));
      if (!taken) break;
      slug = `${base}-${n}`;
    }
    const [row] = await db
      .insert(s.skills)
      .values({
        slug,
        name: k.name,
        kind: skillTypeIn(k.type),
        description: k.description ?? "",
        url: k.url ?? null,
        authorName: k.author ?? githubOwner(k.url)?.name ?? null,
        authorUrl: k.authorUrl ?? githubOwner(k.url)?.url ?? null,
        sourceStars: k.stars ?? null,
        sourceLicense: k.license ?? null,
        createdBy: authorId,
        createdAt: deps.now(),
      })
      .returning({ id: s.skills.id });
    ids.add(row!.id);
  }
  if (ids.size)
    await db.insert(s.promptSkills).values([...ids].map((skillId) => ({ promptId, skillId })));
}
