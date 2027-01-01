import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { slugify } from "../../db/seed-data";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { limitAction } from "../../http/limits";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { detectPromptLang, promptLangSchema, type PromptLang } from "../../shared/core";
import { logModerationAction, type ReportReason } from "../moderation";
import { author, SITEMAP_MAX } from "../prompts";
import { loadSettings } from "../settings";
import { notify } from "../social";
import { judge, logHeld, notifyAuthor, type Outcome } from "./check";

export const ARTICLE_LIMITS = { titleMin: 5, titleMax: 150, bodyMin: 100, bodyMax: 20_000 };

const fields = {
  title: z.string().trim().min(ARTICLE_LIMITS.titleMin).max(ARTICLE_LIMITS.titleMax),
  /** Markdown, shown without raw HTML or images. */
  body: z.string().trim().min(ARTICLE_LIMITS.bodyMin).max(ARTICLE_LIMITS.bodyMax),
  lang: promptLangSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(5),
};
export const createArticleSchema = z.object({
  ...fields,
  tags: fields.tags.default([]),
  turnstileToken: z.string().max(4096).optional(),
});
export const updateArticleSchema = z.object(fields).partial();

type Article = typeof s.articles.$inferSelect;

const normTags = (tags: string[]) => [
  ...new Set(tags.map((t) => t.toLowerCase().trim().replace(/\s+/g, "-")).filter(Boolean)),
];

/** The start of a Markdown text as plain words, for lists and link previews. */
export function excerpt(markdown: string, max = 240): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    // Headings and table rows read as noise once they run into the sentences around them.
    .replace(/^\s*(?:#{1,6}\s|\|).*$/gm, " ")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

const readMinutes = (body: string) => Math.max(1, Math.round(body.split(/\s+/).length / 220));

const isLive = () => and(eq(s.articles.status, "published"), isNull(s.articles.deletedAt))!;

const columns = {
  a: s.articles,
  at: sql<string>`coalesce(${s.articles.publishedAt}, ${s.articles.createdAt})::text`,
  id: s.profiles.id,
  handle: s.profiles.handle,
  displayName: s.profiles.displayName,
  avatarUrl: s.profiles.avatarUrl,
};
type Row = {
  a: Article;
  at: string;
  id: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
};

/** The row with its text in `locale` when the post has it, else as it was written. */
const inLocale = (r: Row, locale?: PromptLang): Row =>
  locale && locale !== r.a.lang && r.a.translation
    ? { ...r, a: { ...r.a, ...r.a.translation, lang: locale } }
    : r;

const item = (r: Row) => ({
  id: r.a.id,
  slug: r.a.slug,
  title: r.a.title,
  excerpt: excerpt(r.a.body),
  lang: r.a.lang,
  tags: r.a.tags,
  author: author(r),
  status: r.a.status,
  readMinutes: readMinutes(r.a.body),
  publishedAt: (r.a.publishedAt ?? r.a.createdAt).toISOString(),
});

/** The check as its author and the admins see it. */
const publicCheck = (a: Article) =>
  a.check ? { verdict: a.check.verdict, reasons: a.check.reasons, summary: a.check.summary } : null;

async function page(deps: AppDeps, where: SQL, q: { cursor?: string; limit: number }) {
  const c = decodeCursor(q.cursor, 2);
  const at = sql`coalesce(${s.articles.publishedAt}, ${s.articles.createdAt})`;
  const rows: Row[] = await deps.db
    .select(columns)
    .from(s.articles)
    .innerJoin(s.profiles, eq(s.profiles.id, s.articles.authorId))
    .where(
      and(
        where,
        isNull(s.articles.deletedAt),
        c
          ? sql`(${at}, ${s.articles.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(at), desc(s.articles.id))
    .limit(q.limit + 1);
  const slice = rows.slice(0, q.limit);
  const last = slice[slice.length - 1];
  return {
    rows: slice,
    nextCursor: rows.length > q.limit && last ? encodeCursor([last.at, last.a.id]) : null,
  };
}

export async function listArticles(
  deps: AppDeps,
  q: { author?: string; tag?: string; locale?: PromptLang; cursor?: string; limit: number },
) {
  const { rows, nextCursor } = await page(
    deps,
    and(
      isLive(),
      q.author ? sql`lower(${s.profiles.handle}) = lower(${q.author})` : undefined,
      q.tag ? sql`${q.tag.toLowerCase()} = any(${s.articles.tags})` : undefined,
    )!,
    q,
  );
  return { items: rows.map((r) => item(inLocale(r, q.locale))), nextCursor };
}

/** Address and date of every live post, for the sitemap. */
export async function articleAddresses(db: Db) {
  const rows = await db
    .select({ slug: s.articles.slug, at: s.articles.publishedAt })
    .from(s.articles)
    .where(isLive())
    .orderBy(desc(s.articles.publishedAt), desc(s.articles.id))
    .limit(SITEMAP_MAX.articles);
  return rows.map((r) => ({ slug: r.slug, at: r.at?.toISOString() ?? null }));
}

/** The viewer's own posts that are not live, so they can follow the review. */
export async function myWaitingArticles(deps: AppDeps, viewer: SessionUser) {
  const { rows } = await page(
    deps,
    and(eq(s.articles.authorId, viewer.id), sql`${s.articles.status} <> 'published'`)!,
    { limit: 20 },
  );
  return { items: rows.map((r) => ({ ...item(r), check: publicCheck(r.a) })) };
}

/** One post. Those not live: only for their author and the admins, with the check's reasons. */
export async function articleBySlug(
  deps: AppDeps,
  viewer: SessionUser | null,
  slug: string,
  locale?: PromptLang,
) {
  const { rows } = await page(deps, eq(s.articles.slug, slug), { limit: 1 });
  const r = rows[0] && inLocale(rows[0], locale);
  const inside = !!r && (viewer?.id === r.a.authorId || viewer?.role === "admin");
  if (!r || (r.a.status !== "published" && !inside))
    throw new ApiError(404, "NOT_FOUND", "No such post");
  return {
    ...item(r),
    body: r.a.body,
    updatedAt: r.a.updatedAt.toISOString(),
    ...(inside ? { check: publicCheck(r.a) } : {}),
  };
}

const answer = (a: Pick<Article, "id" | "slug">, o: Outcome) => ({
  id: a.id,
  slug: a.slug,
  status: o.status,
  check: o.check && {
    verdict: o.check.verdict,
    reasons: o.check.reasons,
    summary: o.check.summary,
  },
});

export async function createArticle(
  deps: AppDeps,
  viewer: SessionUser,
  input: z.infer<typeof createArticleSchema>,
) {
  await limitAction(deps, viewer.id, "article");
  const text = {
    title: input.title,
    body: input.body,
    lang: input.lang ?? detectPromptLang(input.body),
    tags: normTags(input.tags),
  };
  const o = await judge(deps, text);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [row] = await db
      .insert(s.articles)
      .values({
        ...text,
        slug: `${slugify(input.title) || "post"}-${randomBytes(3).toString("hex")}`,
        authorId: viewer.id,
        status: o.status,
        moderationFlags: o.flags,
        check: o.check,
        checkedAt: o.check ? now : null,
        publishedAt: o.status === "published" ? now : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (o.status !== "published") await logHeld(db, row!.id, o, now);
    return answer(row!, o);
  });
}

async function own(deps: AppDeps, viewer: SessionUser, id: string) {
  const [a] = await deps.db.select().from(s.articles).where(eq(s.articles.id, id));
  if (!a || a.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such post");
  if (a.authorId !== viewer.id) throw new ApiError(403, "FORBIDDEN", "Only the author can do that");
  return a;
}

/** An edited post is read again before the new text is shown. */
export async function updateArticle(
  deps: AppDeps,
  viewer: SessionUser,
  id: string,
  input: z.infer<typeof updateArticleSchema>,
) {
  const a = await own(deps, viewer, id);
  if (a.status === "hidden" || a.status === "removed")
    throw new ApiError(403, "FORBIDDEN", "This post is under moderation");
  await limitAction(deps, viewer.id, "article");
  const text = {
    title: input.title ?? a.title,
    body: input.body ?? a.body,
    lang: input.lang ?? a.lang,
    tags: input.tags ? normTags(input.tags) : a.tags,
  };
  const o = await judge(deps, text);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [saved] = await db
      .update(s.articles)
      .set({
        ...text,
        // A translation of the old text would now say something else.
        ...(text.title !== a.title || text.body !== a.body ? { translation: null } : {}),
        status: o.status,
        moderationFlags: o.flags,
        check: o.check,
        checkedAt: o.check ? now : null,
        updatedAt: now,
        ...(o.status === "published" ? { publishedAt: a.publishedAt ?? now } : {}),
      })
      // An admin may have hidden it while the LLM was reading.
      .where(
        and(
          eq(s.articles.id, id),
          isNull(s.articles.deletedAt),
          inArray(s.articles.status, ["published", "pending_review"]),
        ),
      )
      .returning();
    if (!saved) throw new ApiError(409, "CONFLICT", "The post changed meanwhile, reload it");
    if (o.status !== "published") await logHeld(db, id, o, now);
    return answer(saved, o);
  });
}

export async function deleteArticle(deps: AppDeps, viewer: SessionUser, id: string) {
  await own(deps, viewer, id);
  await deps.db.update(s.articles).set({ deletedAt: deps.now() }).where(eq(s.articles.id, id));
}

/** Account deletion: nothing of the author stays public. */
export async function hideArticlesByAuthor(db: Db, authorId: string) {
  await db
    .update(s.articles)
    .set({ status: "hidden" })
    .where(
      and(
        eq(s.articles.authorId, authorId),
        inArray(s.articles.status, ["published", "pending_review"]),
      ),
    );
}

/** Same rule as prompts: one report per person, hidden after `report_hide_threshold` of them. */
export async function reportArticle(
  deps: AppDeps,
  viewer: SessionUser,
  id: string,
  input: { reason: ReportReason; note?: string },
) {
  const [a] = await deps.db
    .select()
    .from(s.articles)
    .where(and(eq(s.articles.id, id), isLive()));
  if (!a) throw new ApiError(404, "NOT_FOUND", "No such post");
  if (a.authorId === viewer.id)
    throw new ApiError(400, "BAD_REQUEST", "You cannot report your own post");
  const now = deps.now();
  const threshold = (await loadSettings(deps.db)).report_hide_threshold;
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [row] = await db
      .insert(s.reports)
      .values({
        reporterId: viewer.id,
        targetType: "article",
        targetId: id,
        reason: input.reason,
        note: input.note ?? null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: s.reports.id });
    if (!row) throw new ApiError(409, "CONFLICT", "You already reported this post");
    const open = await openReports(db, [id]);
    if (open.length >= threshold) {
      await db.update(s.articles).set({ status: "hidden" }).where(eq(s.articles.id, id));
      await logModerationAction(db, {
        actorId: null,
        targetType: "article",
        targetId: id,
        action: "hide",
        reason: `Automatic: ${open.length} reports`,
        at: now,
      });
      await notifyAuthor(db, a, { action: "hide", status: "hidden" }, now);
    }
    return { id: row.id, status: "open" as const };
  });
}

const openReports = (db: Db, ids: string[]) =>
  db
    .select({
      targetId: s.reports.targetId,
      reporterId: s.reports.reporterId,
      reason: s.reports.reason,
      note: s.reports.note,
      createdAt: s.reports.createdAt,
      handle: s.profiles.handle,
      displayName: s.profiles.displayName,
      avatarUrl: s.profiles.avatarUrl,
    })
    .from(s.reports)
    .innerJoin(s.profiles, eq(s.profiles.id, s.reports.reporterId))
    .where(
      and(
        eq(s.reports.targetType, "article"),
        inArray(s.reports.targetId, ids),
        eq(s.reports.status, "open"),
      ),
    )
    .orderBy(desc(s.reports.createdAt));

export const ARTICLE_QUEUES = ["pending", "reported", "hidden"] as const;
export type ArticleQueue = (typeof ARTICLE_QUEUES)[number];

export async function adminArticles(
  deps: AppDeps,
  queue: ArticleQueue,
  q: { cursor?: string; limit: number },
) {
  const where = {
    pending: sql`${s.articles.status} = 'pending_review'`,
    reported: sql`${s.articles.status} = 'published' and exists (select 1 from reports r
      where r.target_type = 'article' and r.target_id = ${s.articles.id} and r.status = 'open')`,
    hidden: sql`${s.articles.status} in ('hidden', 'removed')`,
  }[queue];
  const { rows, nextCursor } = await page(deps, where, q);
  const reports = rows.length
    ? await openReports(
        deps.db,
        rows.map((r) => r.a.id),
      )
    : [];
  return {
    items: rows.map((r) => ({
      ...item(r),
      check: publicCheck(r.a),
      flags: r.a.moderationFlags,
      reports: reports
        .filter((x) => x.targetId === r.a.id)
        .map((x) => ({
          reason: x.reason,
          ...(x.note ? { note: x.note } : {}),
          reporter: author({ ...x, id: x.reporterId }),
          createdAt: x.createdAt.toISOString(),
        })),
    })),
    nextCursor,
  };
}

export const ARTICLE_ACTIONS = ["approve", "hide", "remove", "restore"] as const;
const NEXT = {
  approve: "published",
  restore: "published",
  hide: "hidden",
  remove: "removed",
} as const;

export async function articleAction(
  deps: AppDeps,
  admin: SessionUser,
  id: string,
  action: (typeof ARTICLE_ACTIONS)[number],
  note: string,
) {
  const [a] = await deps.db.select().from(s.articles).where(eq(s.articles.id, id));
  if (!a || a.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such post");
  const status = NEXT[action];
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await db
      .update(s.articles)
      .set({
        status,
        ...(status === "published"
          ? { moderationFlags: [], publishedAt: a.publishedAt ?? now }
          : {}),
      })
      .where(eq(s.articles.id, id));
    const closed = await db
      .update(s.reports)
      .set({ status: status === "published" ? "rejected" : "resolved" })
      .where(
        and(
          eq(s.reports.targetType, "article"),
          eq(s.reports.targetId, id),
          eq(s.reports.status, "open"),
        ),
      )
      .returning({ reporterId: s.reports.reporterId });
    await logModerationAction(db, {
      actorId: admin.id,
      targetType: "article",
      targetId: id,
      action,
      reason: note,
      meta: { from: a.status, to: status },
      at: now,
    });
    for (const r of closed)
      await notify(db, {
        userId: r.reporterId,
        type: "report_result",
        data: { action, status, article: { slug: a.slug, title: a.title } },
        at: now,
      });
    if (a.status !== status) await notifyAuthor(db, a, { action, status, note }, now, admin.id);
    return { status };
  });
}
