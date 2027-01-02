import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";
import { rowsOf, schema as s, type Db } from "../../db";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { limitAction } from "../../http/limits";
import {
  detectPromptLang,
  foldDiacritics,
  LIMITS,
  mediaRequired,
  PROMPT_LICENSES,
  promptKindSchema,
  promptLangSchema,
  vnDayStart,
  vnWeekStart,
  type PromptKind,
  type PromptLang,
} from "../../shared/core";
import { rewardVerifiedShare } from "../credit";
import { loadSettings } from "../settings";
import { logModerationAction } from "../moderation";
import { trialSummary, type TrialSummary } from "../trials";
import { slugify } from "../../db/seed-data";
import {
  buildCards,
  cardColumns,
  cardsByIds,
  isPublic,
  publicCard,
  toMedia,
  type Card,
  type CardRow,
  type CardWithStatus,
  type Media,
} from "./cards";
import { canTranslate, otherLang } from "./translate";
import { mixFeed } from "./mix";
import {
  checkSkillFile,
  createSkill,
  newSkillSchema,
  sharedSkill,
  skillForCheck,
  skillTypeIn,
  skillTypeOut,
  type SharedSkill,
  type SkillChip,
} from "./skills";
import { guessNeeds, NEEDS } from "../../shared/needs";
import { PURPOSE_MAX, type Purpose } from "../../shared/purpose";

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------
export const feedQuerySchema = z.object({
  tab: z.enum(["new", "mix", "top-week", "following"]).default("new"),
  kind: promptKindSchema.optional(),
  /** ?model=a&model=b: prompts made with any of them. */
  model: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  lang: promptLangSchema.optional(),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});
export type FeedQuery = z.infer<typeof feedQuerySchema>;

/**
 * Folds a search box into a prefix tsquery over search_tsv (unaccent, simple config):
 * "Phở bò" → "pho:* & bo:*". Returns null when nothing searchable is left.
 */
export function toTsQuery(q: string): string | null {
  const words = foldDiacritics(q)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.slice(0, 8);
  return words?.length ? words.map((w) => `${w}:*`).join(" & ") : null;
}

/** The prompt number in "#476" or "476"; `only` when the "#" says a number is all they want. */
export function promptNumberIn(q: string): { serial: number; only: boolean } | null {
  const m = /^(#?)\s*(\d{1,9})$/.exec(q.trim());
  return m ? { serial: Number(m[2]), only: m[1] === "#" } : null;
}

/** The search box: a prompt number, the words of the prompt, or the name of its author. */
function searchCond(q: string): SQL | undefined {
  const number = promptNumberIn(q);
  const byNumber = number ? eq(s.prompts.serial, number.serial) : undefined;
  if (number?.only) return byNumber;
  const ts = toTsQuery(q);
  if (!ts) return undefined;
  return or(
    byNumber,
    sql`${s.prompts.searchTsv} @@ to_tsquery('simple', ${ts})`,
    sql`${s.prompts.authorId} in (select id from profiles
      where to_tsvector('simple', extensions.unaccent(display_name || ' ' || handle)) @@ to_tsquery('simple', ${ts}))`,
  );
}

/**
 * This week's likes per prompt, added up once for all of them. Asking prompt by prompt read the
 * whole table of likes for each: over a second on the home page with 1,600 prompts.
 */
const weekLikes = (db: Db, since: Date) =>
  db
    .select({
      promptId: s.likes.promptId,
      score: sql<string>`round(sum(${s.likes.weight})::numeric, 4)`.as("score"),
    })
    .from(s.likes)
    .where(and(sql`${s.likes.weight} is not null`, gte(s.likes.createdAt, since)))
    .groupBy(s.likes.promptId)
    .as("week");

/** Public prompts matching the feed filters (kind, language, model, search box). */
export function filterConds(q: FeedQuery): SQL[] {
  const conds: SQL[] = [isPublic()];
  if (q.kind) conds.push(eq(s.prompts.kind, q.kind));
  if (q.lang) conds.push(eq(s.prompts.lang, q.lang));
  if (q.model?.length)
    conds.push(
      inArray(
        sql`lower(${s.prompts.model})`,
        q.model.map((m) => m.toLowerCase()),
      ),
    );
  if (q.q) {
    // Only signs or emoji: nothing matches, rather than everything.
    conds.push(searchCond(q.q) ?? sql`false`);
  }
  return conds;
}

export async function feed(deps: AppDeps, viewer: SessionUser | null, q: FeedQuery) {
  if (q.tab === "mix") return mixFeed(deps, viewer, q);
  const { db } = deps;
  const conds = filterConds(q);
  if (q.tab === "following") {
    if (!viewer) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to see who you follow");
    conds.push(
      sql`${s.prompts.authorId} in (select followee_id from follows where follower_id = ${viewer.id})`,
    );
  }
  const ts = sql<string>`${s.prompts.publishedAt}::text`;
  if (q.tab === "top-week") return topOfWeek(deps, viewer, q, conds);
  const c = decodeCursor(q.cursor, 2);
  if (c)
    conds.push(
      sql`(${s.prompts.publishedAt}, ${s.prompts.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`,
    );
  const rows = await db
    .select({ ...cardColumns, cTs: ts })
    .from(s.prompts)
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(and(...conds))
    .orderBy(desc(s.prompts.publishedAt), desc(s.prompts.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: (await buildCards(db, deps.storage, page as CardRow[], viewer?.id)).map(publicCard),
    nextCursor: rows.length > q.limit && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

/** Most valid likes since Monday first; prompts without any follow, newest first. */
async function topOfWeek(
  { db, now, storage }: AppDeps,
  viewer: SessionUser | null,
  q: FeedQuery,
  conds: SQL[],
) {
  const week = weekLikes(db, vnWeekStart(now()));
  const score = sql`coalesce(${week.score}, 0)`;
  const c = decodeCursor(q.cursor, 3);
  if (c)
    conds.push(
      sql`(${score}, ${s.prompts.publishedAt}, ${s.prompts.id}) < (${String(c[0])}::numeric, ${String(c[1])}::timestamptz, ${String(c[2])}::uuid)`,
    );
  const rows = await db
    .select({
      ...cardColumns,
      cTs: sql<string>`${s.prompts.publishedAt}::text`,
      // Not named "score": ORDER BY would then sort the text.
      scoreText: sql<string>`${score}::text`.as("score_text"),
    })
    .from(s.prompts)
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .leftJoin(week, eq(week.promptId, s.prompts.id))
    .where(and(...conds))
    .orderBy(desc(score), desc(s.prompts.publishedAt), desc(s.prompts.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: (await buildCards(db, storage, page as CardRow[], viewer?.id)).map(publicCard),
    nextCursor:
      rows.length > q.limit && last ? encodeCursor([last.scoreText, last.cTs, last.id]) : null,
  };
}

/** A page of cards for any extra condition, newest first (profiles, skills, saved). */
export async function cardPage(
  deps: AppDeps,
  viewer: SessionUser | null,
  where: SQL,
  page: { cursor?: string; limit: number },
  order: "published" | "created" = "published",
) {
  const col = order === "published" ? s.prompts.publishedAt : s.prompts.createdAt;
  const conds: SQL[] = [where];
  const c = decodeCursor(page.cursor, 2);
  if (c)
    conds.push(
      sql`(${col}, ${s.prompts.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`,
    );
  const rows = await deps.db
    .select({ ...cardColumns, cTs: sql<string>`${col}::text` })
    .from(s.prompts)
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(and(...conds))
    .orderBy(desc(col), desc(s.prompts.id))
    .limit(page.limit + 1);
  const more = rows.length > page.limit;
  const slice = rows.slice(0, page.limit);
  const last = slice[slice.length - 1];
  return {
    items: await buildCards(deps.db, deps.storage, slice as CardRow[], viewer?.id),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

export async function latestSerial(db: Db): Promise<number> {
  const [r] = await db
    .select({ serial: sql<number>`coalesce(max(${s.prompts.serial}), 0)`.mapWith(Number) })
    .from(s.prompts)
    .where(isPublic());
  return r?.serial ?? 0;
}

export async function models(db: Db) {
  const rows = await db
    .select({ model: s.prompts.model, count: sql<number>`count(*)`.mapWith(Number) })
    .from(s.prompts)
    .where(isPublic())
    .groupBy(s.prompts.model)
    .orderBy(sql`count(*) desc`, asc(s.prompts.model));
  return { items: rows };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
export interface Detail extends Card {
  promptText: string;
  negativePrompt?: string;
  translation?: { lang: PromptLang; text: string };
  params: Record<string, string | number>;
  seed?: number;
  copyCount: number;
  remixCount: number;
  license: "cc-by-4.0" | "cc0" | "custom";
  /** Imported prompts: the original post, so the page can credit its author. */
  source?: { platform: string; url: string; author?: string; postedAt?: string };
  status: CardWithStatus["status"];
  /** Every file, with its storage key, type and size so an author can resend them on PATCH. */
  mediaAll: (Media & { key: string; mime?: string; size?: number })[];
  skills: SkillChip[];
  tags: string[];
  remixOf?: Card;
  /** No translation yet, but POST /prompts/:id/translation can make one. */
  canTranslate: boolean;
  remixChain: Card[];
  related: Card[];
  creditEarned?: number;
  /** When and with which model it was last really run, and what people reported. */
  trials: TrialSummary;
}

type PromptRow = Omit<typeof s.prompts.$inferSelect, "searchTsv">;
/** The search index of a prompt is as long as its text, and no page shows it: it stays behind. */
const { searchTsv: _searchTsv, ...promptColumns } = getTableColumns(s.prompts);

/** Can this viewer see this prompt? Authors see their own drafts; admins see everything. */
export function canSee(p: PromptRow, viewer: SessionUser | null) {
  if (p.deletedAt) return false;
  if (p.status === "published") return true;
  return !!viewer && (viewer.id === p.authorId || viewer.role === "admin");
}

const RELATED = 6;

/**
 * Prompts like this one (MON-128): those that share its skills, tags or model, the most in common
 * first. A skill says more than a tag, and a tag more than the model. When too few share anything,
 * popular prompts of the same kind fill the grid.
 */
function relatedIds(db: Db, p: Pick<PromptRow, "id" | "kind" | "model">) {
  const mineTags = db
    .select({ id: s.promptTags.tagId })
    .from(s.promptTags)
    .where(eq(s.promptTags.promptId, p.id));
  const mineSkills = db
    .select({ id: s.promptSkills.skillId })
    .from(s.promptSkills)
    .where(eq(s.promptSkills.promptId, p.id));
  const byTag = db
    .select({ id: s.promptTags.promptId, n: count().as("tags") })
    .from(s.promptTags)
    .where(inArray(s.promptTags.tagId, mineTags))
    .groupBy(s.promptTags.promptId)
    .as("by_tag");
  const bySkill = db
    .select({ id: s.promptSkills.promptId, n: count().as("skills") })
    .from(s.promptSkills)
    .where(inArray(s.promptSkills.skillId, mineSkills))
    .groupBy(s.promptSkills.promptId)
    .as("by_skill");
  const sameModel = eq(s.prompts.model, p.model);
  const inCommon = sql<number>`coalesce(${bySkill.n}, 0) * 3 + coalesce(${byTag.n}, 0) * 2 + (${sameModel})::int`;
  const sameKind = eq(s.prompts.kind, p.kind);
  return db
    .select({ id: s.prompts.id })
    .from(s.prompts)
    .leftJoin(byTag, eq(byTag.id, s.prompts.id))
    .leftJoin(bySkill, eq(bySkill.id, s.prompts.id))
    .where(and(isPublic(), ne(s.prompts.id, p.id), or(sameKind, sql`${inCommon} > 0`)))
    .orderBy(desc(inCommon), desc(sameKind), desc(s.prompts.likeCount), desc(s.prompts.id))
    .limit(RELATED);
}

export async function detail(
  deps: AppDeps,
  viewer: SessionUser | null,
  by: { slug: string } | { id: string },
): Promise<Detail | null> {
  const { db, storage } = deps;
  const [p] = await db
    .select(promptColumns)
    .from(s.prompts)
    .where("slug" in by ? eq(s.prompts.slug, by.slug) : eq(s.prompts.id, by.id))
    .limit(1);
  if (!p || !canSee(p, viewer)) return null;
  const viewerId = viewer?.id;
  const [cardMap, media, skills, tags, children, related, trials] = await Promise.all([
    cardsByIds(db, storage, [p.id], viewerId),
    db
      .select()
      .from(s.promptMedia)
      .where(eq(s.promptMedia.promptId, p.id))
      .orderBy(asc(s.promptMedia.position)),
    db
      .select({ id: s.skills.id, slug: s.skills.slug, name: s.skills.name, kind: s.skills.kind })
      .from(s.promptSkills)
      .innerJoin(s.skills, eq(s.skills.id, s.promptSkills.skillId))
      .where(eq(s.promptSkills.promptId, p.id))
      .orderBy(asc(s.skills.name)),
    db
      .select({ name: s.tags.name })
      .from(s.promptTags)
      .innerJoin(s.tags, eq(s.tags.id, s.promptTags.tagId))
      .where(eq(s.promptTags.promptId, p.id))
      .orderBy(asc(s.tags.name)),
    db
      .select({ id: s.prompts.id })
      .from(s.prompts)
      .where(and(eq(s.prompts.remixOf, p.id), isPublic()))
      .orderBy(asc(s.prompts.publishedAt))
      .limit(10),
    relatedIds(db, p),
    trialSummary(db, p.id, viewerId),
  ]);
  // Ancestors, nearest first, at most 10 steps.
  const ancestors: string[] = [];
  let parent = p.remixOf;
  while (parent && ancestors.length < 10 && !ancestors.includes(parent)) {
    const [row] = await db
      .select({ id: s.prompts.id, remixOf: s.prompts.remixOf, ok: isPublic() })
      .from(s.prompts)
      .where(eq(s.prompts.id, parent));
    if (!row) break;
    if (row.ok) ancestors.push(row.id);
    parent = row.remixOf;
  }
  const others = await cardsByIds(
    db,
    storage,
    [...ancestors, ...children.map((c) => c.id), ...related.map((r) => r.id)],
    viewerId,
  );
  const card = cardMap.get(p.id)!;
  const pick = (id: string) => (others.get(id) ? publicCard(others.get(id)!) : null);
  const mediaKeys = media.map((m) => m.storageKey);
  const sizes = new Map(
    mediaKeys.length
      ? (
          await db
            .select({ key: s.uploads.key, size: s.uploads.size })
            .from(s.uploads)
            .where(inArray(s.uploads.key, mediaKeys))
        ).map((u) => [u.key, u.size] as const)
      : [],
  );
  const other = otherLang(p.lang);
  const translated = p.translations[other]?.prompt;
  const params = Object.fromEntries(
    Object.entries(p.params).filter(
      (e): e is [string, string | number] => typeof e[1] === "string" || typeof e[1] === "number",
    ),
  );
  const out: Detail = {
    ...publicCard(card),
    promptText: p.promptText,
    ...(p.negativePrompt ? { negativePrompt: p.negativePrompt } : {}),
    ...(translated ? { translation: { lang: other, text: translated } } : {}),
    canTranslate: !translated && canTranslate(deps, p),
    params,
    ...(p.seed != null ? { seed: p.seed } : {}),
    copyCount: p.copyCount,
    remixCount: p.remixCount,
    license: p.license,
    ...(p.sourceUrl
      ? {
          source: {
            platform: p.sourcePlatform ?? "web",
            url: p.sourceUrl,
            ...(p.sourceAuthor ? { author: p.sourceAuthor } : {}),
            ...(p.sourcePostedAt ? { postedAt: p.sourcePostedAt.toISOString() } : {}),
          },
        }
      : {}),
    status: p.status,
    mediaAll: media.map((m) => ({
      ...toMedia(storage, m),
      key: m.storageKey,
      ...(m.mime ? { mime: m.mime } : {}),
      ...(sizes.get(m.storageKey) ? { size: sizes.get(m.storageKey)! } : {}),
    })),
    skills: skills.map((k) => ({
      id: k.id,
      slug: k.slug,
      name: k.name,
      type: skillTypeOut(k.kind),
    })),
    tags: tags.map((t) => t.name),
    ...(ancestors[0] && pick(ancestors[0]) ? { remixOf: pick(ancestors[0])! } : {}),
    remixChain: [
      ...[...ancestors].reverse().map(pick),
      publicCard(card),
      ...children.map((c) => pick(c.id)),
    ].filter((c): c is Card => !!c),
    trials,
    related: related.map((r) => pick(r.id)).filter((c): c is Card => !!c),
  };
  if (viewer && viewer.id === p.authorId) out.creditEarned = await creditEarned(db, p.id);
  return out;
}

/** Owner only: Credit this prompt earned (rewards minus clawbacks, revoked rows excluded). */
async function creditEarned(db: Db, promptId: string): Promise<number> {
  const [r] = await db
    .select({ sum: sql<number>`coalesce(sum(${s.creditLedger.amount}), 0)`.mapWith(Number) })
    .from(s.creditLedger)
    .where(
      and(
        sql`${s.creditLedger.source} ->> 'promptId' = ${promptId}`,
        ne(s.creditLedger.status, "revoked"),
      ),
    );
  return r?.sum ?? 0;
}

// ---------------------------------------------------------------------------
// Post, edit, delete
// ---------------------------------------------------------------------------
export const uploadedMediaSchema = z.object({
  key: z.string().min(1).max(300),
  kind: z.enum(["image", "video", "screenshot"]),
  mime: z.string().min(1).max(100),
  /** Required for a new upload; may be left out when resending media already on the ticket. */
  size: z.number().int().positive().optional(),
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000),
  durationS: z.number().positive().max(LIMITS.videoMaxSeconds).optional(),
});
const paramsSchema = z
  .record(z.string().min(1).max(60), z.union([z.string().max(500), z.number()]))
  .refine((o) => Object.keys(o).length <= 40, "At most 40 params");

const fields = {
  kind: promptKindSchema,
  title: z.string().trim().min(1).max(200),
  promptText: z.string().max(LIMITS.promptMaxChars),
  negativePrompt: z.string().max(LIMITS.promptMaxChars).nullable(),
  /** What it is for, one line in the language of the prompt; "" lets the LLM write it. */
  purpose: z.string().trim().max(PURPOSE_MAX),
  /** What it takes to use it; null lets the site work it out. */
  needs: z.enum(NEEDS).nullable(),
  lang: promptLangSchema,
  model: z.string().trim().max(80),
  params: paramsSchema,
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  license: z.enum(PROMPT_LICENSES),
  skillIds: z.array(z.uuid()).max(10),
  newSkill: newSkillSchema,
  tags: z.array(z.string().trim().min(1).max(32)).max(10),
  media: z.array(uploadedMediaSchema).max(LIMITS.mediaPerPrompt),
  remixOf: z.uuid().nullable(),
  publish: z.boolean(),
  turnstileToken: z.string().max(4096),
};
export const createPromptSchema = z.object({
  ...fields,
  promptText: fields.promptText.optional(),
  negativePrompt: fields.negativePrompt.optional(),
  purpose: fields.purpose.optional(),
  needs: fields.needs.optional(),
  lang: fields.lang.optional(),
  model: fields.model.optional(),
  params: fields.params.optional(),
  seed: fields.seed.optional(),
  license: fields.license.optional(),
  skillIds: fields.skillIds.optional(),
  newSkill: fields.newSkill.optional(),
  tags: fields.tags.optional(),
  media: fields.media.optional(),
  remixOf: fields.remixOf.optional(),
  publish: fields.publish.default(false),
  turnstileToken: fields.turnstileToken.optional(),
});
export const updatePromptSchema = createPromptSchema.partial().extend({
  publish: z.boolean().optional(),
});
export type CreatePromptInput = z.infer<typeof createPromptSchema>;
export type UpdatePromptInput = z.infer<typeof updatePromptSchema>;
type UploadedMedia = z.infer<typeof uploadedMediaSchema>;

const normTags = (tags: string[]) => [
  ...new Set(tags.map((t) => t.toLowerCase().trim().replace(/\s+/g, "-")).filter(Boolean)),
];

/** Media keys must be the viewer's own prompt-media uploads, with the type and size we signed. */
/**
 * Media keys must be the viewer's own prompt-media uploads, with the type and size we signed.
 * On PATCH, keys already attached to the ticket are accepted as they are (a resumed draft sends
 * back what GET returned, including seed media that never went through /uploads).
 */
async function checkMedia(
  deps: AppDeps,
  viewer: SessionUser,
  media: UploadedMedia[],
  attached: Map<string, { mime: string | null }> = new Map(),
) {
  if (!media.length) return;
  const keys = media.map((m) => m.key);
  if (new Set(keys).size !== keys.length)
    throw new ApiError(400, "BAD_REQUEST", "The same file appears twice");
  const rows = await deps.db.select().from(s.uploads).where(inArray(s.uploads.key, keys));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  for (const m of media) {
    const u = byKey.get(m.key);
    const kept = attached.get(m.key);
    if (kept) {
      const mime = kept.mime ?? u?.mime ?? m.mime;
      if (mime !== m.mime || (u && m.size !== undefined && u.size !== m.size))
        throw new ApiError(400, "BAD_REQUEST", `File ${m.key} does not match the ticket`);
      if ((m.kind === "video") !== mime.startsWith("video/"))
        throw new ApiError(400, "BAD_REQUEST", `File ${m.key} is not a ${m.kind}`);
      continue;
    }
    if (!u || u.ownerId !== viewer.id || u.purpose !== "prompt-media")
      throw new ApiError(400, "BAD_REQUEST", `Unknown upload ${m.key}`);
    if (deps.storage.kind === "local" && u.status !== "uploaded")
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} was not uploaded`);
    if (u.mime !== m.mime || m.size === undefined || u.size !== m.size)
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} does not match its upload`);
    const isVideo = u.mime.startsWith("video/");
    if ((m.kind === "video") !== isVideo)
      throw new ApiError(400, "BAD_REQUEST", `File ${m.key} is not a ${m.kind}`);
  }
}

/**
 * Publishing needs the full ticket (gap decision 1): prompt, model and 1..10 files. App and agent
 * prompts may have no file (decision 2026-12-17: text-only LLM prompts).
 */
function assertPublishable(p: {
  kind: PromptKind;
  promptText: string;
  model: string;
  mediaCount: number;
}) {
  const missing: string[] = [];
  if (!p.promptText.trim()) missing.push("promptText");
  if (!p.model.trim()) missing.push("model");
  if (p.mediaCount < 1 && mediaRequired(p.kind)) missing.push("media");
  if (missing.length)
    throw new ApiError(400, "BAD_REQUEST", "Fill in every field before publishing", { missing });
}

/** 20 published posts per Vietnam day (gap decision 2). Drafts do not count. */
async function assertDailyLimit(deps: AppDeps, viewer: SessionUser) {
  const settings = await loadSettings(deps.db);
  const [r] = await deps.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(s.prompts)
    .where(
      and(eq(s.prompts.authorId, viewer.id), gte(s.prompts.submittedAt, vnDayStart(deps.now()))),
    );
  if ((r?.n ?? 0) >= settings.posts_per_day)
    throw new ApiError(
      429,
      "RATE_LIMITED",
      `You can publish ${settings.posts_per_day} tickets per day`,
      { reason: "daily_post_limit", limit: settings.posts_per_day },
      {
        "Retry-After": String(
          Math.ceil((vnDayStart(deps.now()).getTime() + 86_400_000 - deps.now().getTime()) / 1000),
        ),
      },
    );
}

export async function setTags(db: Db, promptId: string, tags: string[]) {
  await db.delete(s.promptTags).where(eq(s.promptTags.promptId, promptId));
  const names = normTags(tags);
  if (!names.length) return;
  await db
    .insert(s.tags)
    .values(names.map((name) => ({ name })))
    .onConflictDoNothing();
  const rows = await db.select().from(s.tags).where(inArray(s.tags.name, names));
  await db.insert(s.promptTags).values(rows.map((t) => ({ promptId, tagId: t.id })));
}

async function setSkills(db: Db, promptId: string, ids: string[]) {
  await db.delete(s.promptSkills).where(eq(s.promptSkills.promptId, promptId));
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = await db
    .select({ id: s.skills.id })
    .from(s.skills)
    .where(inArray(s.skills.id, unique));
  if (found.length !== unique.length) throw new ApiError(400, "BAD_REQUEST", "Unknown skill");
  await db.insert(s.promptSkills).values(unique.map((skillId) => ({ promptId, skillId })));
}

/** Extra media facts only the import pipeline sends (it processed the files itself). */
export type MediaRow = UploadedMedia & { posterKey?: string; phash?: string; blurhash?: string };

export async function setMedia(db: Db, promptId: string, media: MediaRow[]) {
  await db.delete(s.promptMedia).where(eq(s.promptMedia.promptId, promptId));
  if (!media.length) return;
  await db.insert(s.promptMedia).values(
    media.map((m, i) => ({
      promptId,
      position: i,
      kind: m.kind,
      storageKey: m.key,
      mime: m.mime,
      width: m.width,
      height: m.height,
      durationSec: m.durationS ?? null,
      posterKey: m.posterKey ?? null,
      phash: m.phash ?? null,
      blurhash: m.blurhash ?? null,
    })),
  );
}

/** Runs the automatic check and returns the status a publish ends in. */
async function moderate(
  deps: AppDeps,
  db: Db,
  promptId: string,
  input: {
    title: string;
    promptText: string;
    negativePrompt?: string | null;
    tags: string[];
    media: { key: string; mime: string; posterKey?: string | null }[];
  },
) {
  const result = await deps.moderator.check(input);
  if (result.verdict === "clean") return { status: "published" as const, flags: [] };
  await logModerationAction(db, {
    actorId: null,
    targetType: "prompt",
    targetId: promptId,
    action: "flag",
    reason: "Automatic check",
    meta: { reasons: result.reasons },
  });
  return { status: "pending_review" as const, flags: result.reasons };
}

// ---------------------------------------------------------------------------
// System LLM check at publish time (PUBLISH_VERIFY): is this a real, reusable prompt?
// ---------------------------------------------------------------------------
/** Moderation flags of tickets the system LLM holds back. */
export const LLM_INVALID = "llm:invalid";
export const LLM_UNCHECKED = "llm:unchecked";

type LlmCheck = {
  verdict: "valid" | "invalid" | "error";
  reasons: string[];
  summary: string;
  purpose?: Purpose;
  latencyMs: number;
};

/** The system LLM's verdict, or null when the check is off. A checker failure is "error". */
async function llmCheck(
  deps: AppDeps,
  viewer: SessionUser,
  input: {
    kind: PromptKind;
    lang: "en" | "vi";
    title: string;
    promptText: string;
    negativePrompt?: string | null;
    model: string;
    tags: string[];
    purpose?: string;
    skill?: SharedSkill;
  },
): Promise<LlmCheck | null> {
  if (!deps.env.publishVerify) return null;
  await limitAction(deps, viewer.id, "llm");
  const started = Date.now();
  try {
    const r = await deps.ai.verifier.verify(input);
    return { ...r, latencyMs: Date.now() - started };
  } catch (err) {
    console.error("publish verify failed", err instanceof Error ? err.message : err);
    return { verdict: "error", reasons: [], summary: "", latencyMs: Date.now() - started };
  }
}

/** Has this author had another ticket live? Then a checker failure does not hold the new one. */
async function isKnownAuthor(db: Db, authorId: string, exceptId: string) {
  const [p] = await db
    .select({ id: s.prompts.id })
    .from(s.prompts)
    .where(and(eq(s.prompts.authorId, authorId), ne(s.prompts.id, exceptId), isPublic()))
    .limit(1);
  return !!p;
}

/**
 * Inside the publish transaction: an "invalid" verdict holds a ticket that would go live. When the
 * checker itself failed, a first-time author waits too (spam accounts are new accounts); the
 * recheck-prompts job (tryrun/recheck.ts) asks again and publishes it, usually within the hour.
 */
async function holdUnlessChecked<S extends string>(
  db: Db,
  authorId: string,
  id: string,
  status: S,
  check: LlmCheck | null,
): Promise<S | "pending_review"> {
  if (!check || check.verdict === "valid" || status !== "published") return status;
  const invalid = check.verdict === "invalid";
  if (!invalid && (await isKnownAuthor(db, authorId, id))) return status;
  await db
    .update(s.prompts)
    .set({
      status: "pending_review",
      moderationFlags: sql`coalesce(${s.prompts.moderationFlags}, '[]'::jsonb) || ${JSON.stringify([invalid ? LLM_INVALID : LLM_UNCHECKED])}::jsonb`,
    })
    .where(eq(s.prompts.id, id));
  await logModerationAction(db, {
    actorId: null,
    targetType: "prompt",
    targetId: id,
    action: "flag",
    reason: invalid
      ? "System LLM: not a valid prompt"
      : "System LLM did not answer: waiting for another check",
    meta: { reasons: check.reasons, summary: check.summary },
  });
  return "pending_review" as const;
}

/**
 * Adds the LLM's lines for the languages that have none; a line already there (the author's) stays.
 * Call it before reading updated_at for the verdict: the update moves it.
 */
export async function fillPurpose(db: Db, id: string, written: Purpose | undefined) {
  if (!written?.en && !written?.vi) return;
  await db.execute(
    sql`update prompts set purpose = ${JSON.stringify(written)}::jsonb || purpose where id = ${id}`,
  );
}

/**
 * After the transaction: keeps the verdict (the author sees the reasons on the ticket, and a
 * later "verify" reuses it) and grants the share reward when it is valid and live. A failure is kept
 * too, so the recheck-prompts job finds it.
 */
async function recordCheck(deps: AppDeps, authorId: string, id: string, check: LlmCheck | null) {
  if (!check) return;
  if (check.verdict === "valid") await fillPurpose(deps.db, id, check.purpose);
  const [p] = await deps.db
    .select({ updatedAt: s.prompts.updatedAt })
    .from(s.prompts)
    .where(eq(s.prompts.id, id));
  await deps.db.insert(s.promptVerifications).values({
    promptId: id,
    requestedBy: authorId,
    verdict: check.verdict,
    reasons: check.reasons,
    summary: check.summary,
    model: deps.ai.verifier.model,
    promptUpdatedAt: p!.updatedAt,
    latencyMs: check.latencyMs,
    createdAt: deps.now(),
  });
  if (check.verdict === "valid")
    await rewardVerifiedShare(deps, {
      promptId: id,
      verdict: "valid",
      reason: check.summary || check.reasons[0],
      model: deps.ai.verifier.model,
    });
}

export async function createPrompt(deps: AppDeps, viewer: SessionUser, input: CreatePromptInput) {
  const media = input.media ?? [];
  const promptText = input.promptText ?? "";
  const model = input.model ?? "";
  if (input.publish) {
    assertPublishable({ kind: input.kind, promptText, model, mediaCount: media.length });
    await assertDailyLimit(deps, viewer);
  }
  await checkMedia(deps, viewer, media);
  if (input.remixOf) {
    const [parent] = await deps.db
      .select({ id: s.prompts.id })
      .from(s.prompts)
      .where(and(eq(s.prompts.id, input.remixOf), isPublic()));
    if (!parent) throw new ApiError(400, "BAD_REQUEST", "remixOf is not a published ticket");
  }
  const file = input.newSkill
    ? await checkSkillFile(deps, viewer, input.newSkill, promptText)
    : undefined;
  const skill =
    input.newSkill && (file || input.newSkill.type === "comfyui_workflow")
      ? skillForCheck(skillTypeIn(input.newSkill.type), input.newSkill.description, file)
      : undefined;
  // Outside the transaction: the LLM can take seconds.
  const check = input.publish
    ? await llmCheck(deps, viewer, {
        kind: input.kind,
        lang: input.lang ?? detectPromptLang(promptText || input.title),
        title: input.title,
        promptText,
        negativePrompt: input.negativePrompt ?? null,
        model,
        tags: input.tags ?? [],
        ...(input.purpose ? { purpose: input.purpose } : {}),
        ...(skill ? { skill } : {}),
      })
    : null;
  const now = deps.now();
  const created = await deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [next] = await rowsOf<{ serial: string | number }>(
      db,
      sql`select nextval('ticket_serial_seq') as serial`,
    );
    const serial = Number(next!.serial);
    const slug = `${slugify(input.title) || "ticket"}-${serial}`;
    const lang = input.lang ?? detectPromptLang(promptText || input.title);
    const [row] = await db
      .insert(s.prompts)
      .values({
        serial,
        slug,
        authorId: viewer.id,
        kind: input.kind,
        title: input.title,
        promptText,
        negativePrompt: input.negativePrompt ?? null,
        lang,
        purpose: input.purpose ? { [lang]: input.purpose } : {},
        needs: input.needs ?? null,
        model,
        params: input.params ?? {},
        seed: input.seed ?? null,
        license: input.license ?? "cc-by-4.0",
        remixOf: input.remixOf ?? null,
        status: "draft",
        createdAt: now,
      })
      .returning({ id: s.prompts.id });
    const id = row!.id;
    const skillIds = [...(input.skillIds ?? [])];
    if (input.newSkill) skillIds.push((await createSkill(deps, db, viewer, input.newSkill)).id);
    await setSkills(db, id, skillIds);
    await setTags(db, id, input.tags ?? []);
    await setMedia(db, id, media);
    let status: "draft" | "published" | "pending_review" = "draft";
    if (input.publish)
      status = await holdUnlessChecked(
        db,
        viewer.id,
        id,
        await publishInTx(deps, db, id, now, skill),
        check,
      );
    return { id, slug, serial, status };
  });
  await recordCheck(deps, viewer.id, created.id, check);
  return created;
}

/** Moves a draft to published or pending_review; counts toward the daily limit. */
export async function publishInTx(
  deps: AppDeps,
  db: Db,
  id: string,
  now: Date,
  /** The workflow or file shared with it, which may need more than the prompt itself. */
  skill?: SharedSkill,
) {
  const [p] = await db.select().from(s.prompts).where(eq(s.prompts.id, id));
  const tags = await db
    .select({ name: s.tags.name })
    .from(s.promptTags)
    .innerJoin(s.tags, eq(s.tags.id, s.promptTags.tagId))
    .where(eq(s.promptTags.promptId, id));
  const media = await db
    .select({
      key: s.promptMedia.storageKey,
      mime: s.promptMedia.mime,
      posterKey: s.promptMedia.posterKey,
    })
    .from(s.promptMedia)
    .where(eq(s.promptMedia.promptId, id));
  const verdict = await moderate(deps, db, id, {
    title: [p!.title, ...Object.values(p!.purpose)].join("\n"),
    promptText: p!.promptText,
    negativePrompt: p!.negativePrompt,
    tags: tags.map((t) => t.name),
    media: media.map((m) => ({ key: m.key, mime: m.mime ?? "", posterKey: m.posterKey })),
  });
  await db
    .update(s.prompts)
    .set({
      status: verdict.status,
      needs: p!.needs ?? guessNeeds({ ...p!, skill }),
      moderationFlags: verdict.flags,
      submittedAt: p!.submittedAt ?? now,
      publishedAt: verdict.status === "published" ? (p!.publishedAt ?? now) : p!.publishedAt,
    })
    .where(eq(s.prompts.id, id));
  if (verdict.status === "published" && p!.remixOf && !p!.publishedAt)
    await db
      .update(s.prompts)
      .set({ remixCount: sql`${s.prompts.remixCount} + 1` })
      .where(eq(s.prompts.id, p!.remixOf));
  return verdict.status;
}

async function ownPrompt(deps: AppDeps, viewer: SessionUser, id: string) {
  const [p] = await deps.db.select().from(s.prompts).where(eq(s.prompts.id, id));
  if (!p || p.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  if (p.authorId !== viewer.id) throw new ApiError(403, "FORBIDDEN", "Only the author can do that");
  return p;
}

/**
 * The purpose lines after an edit. A new line from the author replaces both (the other language is
 * written again by the LLM); a changed prompt drops lines that may no longer be true.
 */
function nextPurpose(
  p: Pick<PromptRow, "purpose" | "title" | "promptText">,
  input: UpdatePromptInput,
  lang: PromptLang,
): Purpose {
  const same = p.purpose[lang] ?? "";
  if (input.purpose !== undefined && input.purpose !== same)
    return input.purpose ? { [lang]: input.purpose } : {};
  const changed = input.promptText !== undefined && input.promptText !== p.promptText;
  if (!changed) return p.purpose;
  return input.purpose ? { [lang]: input.purpose } : {};
}

export async function updatePrompt(
  deps: AppDeps,
  viewer: SessionUser,
  id: string,
  input: UpdatePromptInput,
) {
  const p = await ownPrompt(deps, viewer, id);
  if (p.status === "removed" || p.status === "hidden")
    throw new ApiError(403, "FORBIDDEN", "This ticket is under moderation");
  if (input.media) {
    const attached = await deps.db
      .select({ key: s.promptMedia.storageKey, mime: s.promptMedia.mime })
      .from(s.promptMedia)
      .where(eq(s.promptMedia.promptId, id));
    await checkMedia(deps, viewer, input.media, new Map(attached.map((a) => [a.key, a])));
  }
  const goingToPublish = input.publish === true && p.status === "draft";
  const mediaCount =
    input.media?.length ??
    (
      await deps.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(s.promptMedia)
        .where(eq(s.promptMedia.promptId, id))
    )[0]!.n;
  const promptText = input.promptText ?? p.promptText;
  const model = input.model ?? p.model;
  const live = p.status === "published" || p.status === "pending_review";
  if (goingToPublish || live)
    assertPublishable({ kind: input.kind ?? p.kind, promptText, model, mediaCount });
  if (goingToPublish && !p.submittedAt) await assertDailyLimit(deps, viewer);
  const lang = input.lang ?? p.lang;
  const purpose = nextPurpose(p, input, lang);
  const contentChanged =
    purpose !== p.purpose ||
    input.title !== undefined ||
    input.promptText !== undefined ||
    input.negativePrompt !== undefined ||
    input.tags !== undefined ||
    input.media !== undefined;
  const recheck = goingToPublish || (live && contentChanged);
  // A guess made for the old text may be wrong for the new one.
  const needsStale =
    (input.promptText !== undefined && input.promptText !== p.promptText) ||
    (input.model !== undefined && input.model !== p.model) ||
    (input.kind !== undefined && input.kind !== p.kind);
  if (input.newSkill) await checkSkillFile(deps, viewer, input.newSkill, promptText);
  const skill = recheck || needsStale ? await sharedSkill(deps, id, viewer.id) : undefined;
  const check = recheck
    ? await llmCheck(deps, viewer, {
        kind: input.kind ?? p.kind,
        lang,
        title: input.title ?? p.title,
        promptText,
        negativePrompt:
          input.negativePrompt !== undefined ? input.negativePrompt : p.negativePrompt,
        model,
        tags:
          input.tags ??
          (
            await deps.db
              .select({ name: s.tags.name })
              .from(s.promptTags)
              .innerJoin(s.tags, eq(s.tags.id, s.promptTags.tagId))
              .where(eq(s.promptTags.promptId, id))
          ).map((t) => t.name),
        ...(purpose[lang] ? { purpose: purpose[lang] } : {}),
        skill,
      })
    : null;
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await db
      .update(s.prompts)
      .set({
        // Always set something: a PATCH may carry only media, tags or publish.
        updatedAt: now,
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.promptText !== undefined ? { promptText: input.promptText } : {}),
        ...(input.negativePrompt !== undefined ? { negativePrompt: input.negativePrompt } : {}),
        ...(input.lang ? { lang: input.lang } : {}),
        purpose,
        // A translation of the old text would now say something else.
        ...((input.promptText !== undefined && input.promptText !== p.promptText) ||
        // Seed prompts have a translated title.
        (input.title !== undefined && input.title !== p.title) ||
        (input.lang && input.lang !== p.lang)
          ? { translations: {} }
          : {}),
        ...(input.needs !== undefined || needsStale
          ? {
              needs:
                input.needs ??
                // A draft gets its guess when it is published.
                (live
                  ? guessNeeds({ kind: input.kind ?? p.kind, model, promptText, skill })
                  : null),
            }
          : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.params ? { params: input.params } : {}),
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.license ? { license: input.license } : {}),
      })
      .where(eq(s.prompts.id, id));
    if (input.skillIds || input.newSkill) {
      const ids = [...(input.skillIds ?? [])];
      if (input.newSkill) ids.push((await createSkill(deps, db, viewer, input.newSkill)).id);
      await setSkills(db, id, ids);
    }
    if (input.tags) await setTags(db, id, input.tags);
    if (input.media) await setMedia(db, id, input.media);
    // Publishing a draft, or editing a live ticket, runs the automatic check again.
    if (recheck)
      await holdUnlessChecked(
        db,
        viewer.id,
        id,
        await publishInTx(deps, db, id, now, skill),
        check,
      );
  });
  await recordCheck(deps, viewer.id, id, check);
  return (await detail(deps, viewer, { id }))!;
}

export async function deletePrompt(deps: AppDeps, viewer: SessionUser, id: string) {
  const [p] = await deps.db.select().from(s.prompts).where(eq(s.prompts.id, id));
  if (!p || p.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  if (p.authorId !== viewer.id && viewer.role !== "admin")
    throw new ApiError(403, "FORBIDDEN", "Only the author or an admin can delete this ticket");
  await deps.db.update(s.prompts).set({ deletedAt: deps.now() }).where(eq(s.prompts.id, id));
  if (viewer.role === "admin" && p.authorId !== viewer.id)
    await logModerationAction(deps.db, {
      actorId: viewer.id,
      targetType: "prompt",
      targetId: id,
      action: "remove",
      reason: "Deleted by admin",
    });
}

export async function recordCopy(deps: AppDeps, id: string) {
  const r = await deps.db
    .update(s.prompts)
    .set({ copyCount: sql`${s.prompts.copyCount} + 1` })
    .where(and(eq(s.prompts.id, id), isPublic()))
    .returning({ id: s.prompts.id });
  if (!r.length) throw new ApiError(404, "NOT_FOUND", "No such ticket");
}

export const myPromptsQuery = z.object({
  status: z.enum(["draft", "published", "pending_review", "hidden", "removed"]).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});

export function myPrompts(deps: AppDeps, viewer: SessionUser, q: z.infer<typeof myPromptsQuery>) {
  const where = and(
    eq(s.prompts.authorId, viewer.id),
    isNull(s.prompts.deletedAt),
    q.status ? eq(s.prompts.status, q.status) : undefined,
  )!;
  return cardPage(deps, viewer, where, q, "created");
}

// ---------------------------------------------------------------------------
// Used by other modules (through index.ts)
// ---------------------------------------------------------------------------
export async function findPublicPrompt(db: Db, id: string) {
  const [p] = await db
    .select({
      id: s.prompts.id,
      authorId: s.prompts.authorId,
      slug: s.prompts.slug,
      title: s.prompts.title,
    })
    .from(s.prompts)
    .where(and(eq(s.prompts.id, id), isPublic()));
  return p ?? null;
}

export async function findPrompt(db: Db, id: string) {
  const [p] = await db.select().from(s.prompts).where(eq(s.prompts.id, id));
  return p ?? null;
}

type Counter = "likeCount" | "saveCount" | "commentCount";
export async function bumpCounter(db: Db, id: string, counter: Counter, delta: number) {
  const col = s.prompts[counter];
  const [r] = await db
    .update(s.prompts)
    .set({ [counter]: sql`greatest(${col} + ${delta}, 0)` })
    .where(eq(s.prompts.id, id))
    .returning({ value: col });
  return r?.value ?? 0;
}

export async function addValidLikeScore(db: Db, id: string, delta: number) {
  await db
    .update(s.prompts)
    .set({ validLikeScore: sql`greatest(${s.prompts.validLikeScore} + ${delta}, 0)` })
    .where(eq(s.prompts.id, id));
}

export async function setPromptStatus(
  db: Db,
  id: string,
  status: "published" | "hidden" | "removed" | "pending_review",
  now: Date,
) {
  await db
    .update(s.prompts)
    .set({
      status,
      ...(status === "published"
        ? {
            publishedAt: sql`coalesce(${s.prompts.publishedAt}, ${now.toISOString()}::timestamptz)`,
          }
        : {}),
    })
    .where(eq(s.prompts.id, id));
}

/** Account deletion: hide every live ticket of the author. */
export async function hideAllByAuthor(db: Db, authorId: string) {
  await db
    .update(s.prompts)
    .set({ status: "hidden" })
    .where(
      and(
        eq(s.prompts.authorId, authorId),
        or(eq(s.prompts.status, "published"), eq(s.prompts.status, "pending_review")),
      ),
    );
}
