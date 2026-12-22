import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import type { AppDeps } from "../../http/types";
import type { JobResult } from "../credit";
import { logModerationAction } from "../moderation";
import { LLM_INVALID, LLM_UNCHECKED } from "../prompts";
import { notify } from "../social";
import { AiQuotaError } from "../tryrun";
import type { ArticleCheck } from "../../db/schema/articles";

const HALF_HOUR = 1_800_000;
/** No new verdict starts after this: one can take 2 minutes and the cron call waits 240 s. */
const TIME_BUDGET_MS = 75_000;
const BATCH = 10;

export interface ArticleText {
  title: string;
  body: string;
  lang: "en" | "vi";
  tags: string[];
}
type Article = typeof s.articles.$inferSelect;

/** Where a text ends up: its status, why it is held, and the LLM's answer (null = LLM check off). */
export interface Outcome {
  status: "published" | "pending_review";
  flags: string[];
  check: ArticleCheck | null;
}

async function askLlm(deps: AppDeps, a: ArticleText): Promise<ArticleCheck> {
  const { model } = deps.ai.verifier;
  const r = await deps.ai.verifier.verify({
    kind: "article",
    lang: a.lang,
    title: a.title,
    promptText: a.body,
    model: "",
    tags: a.tags,
  });
  return { verdict: r.verdict, reasons: r.reasons, summary: r.summary, model };
}

const outcomeOf = (check: ArticleCheck): Outcome =>
  check.verdict === "valid"
    ? { status: "published", flags: [], check }
    : {
        status: "pending_review",
        flags: [check.verdict === "invalid" ? LLM_INVALID : LLM_UNCHECKED],
        check,
      };

/**
 * Nothing goes live unread: "valid" publishes, "invalid" waits for the admin, and when the LLM
 * gives no answer the post waits for the recheck-articles job. The keyword list only stands in
 * where the LLM check is off (local): it would hold every post that merely discusses deepfakes.
 */
export async function judge(deps: AppDeps, a: ArticleText): Promise<Outcome> {
  if (!deps.env.publishVerify) {
    const r = await deps.moderator.check({ ...a, promptText: a.body, media: [] });
    return r.verdict === "clean"
      ? { status: "published", flags: [], check: null }
      : { status: "pending_review", flags: r.reasons, check: null };
  }
  try {
    return outcomeOf(await askLlm(deps, a));
  } catch (err) {
    console.error("article check failed", err instanceof Error ? err.message : err);
    return outcomeOf({
      verdict: "error",
      reasons: [],
      summary: "",
      model: deps.ai.verifier.model,
    });
  }
}

/** Audit row for a post the automatic check held back. */
export const logHeld = (db: Db, id: string, o: Outcome, at: Date) =>
  logModerationAction(db, {
    actorId: null,
    targetType: "article",
    targetId: id,
    action: "flag",
    reason:
      o.check?.verdict === "invalid"
        ? "System LLM: not a post about AI worth publishing"
        : o.check
          ? "System LLM did not answer: waiting for another check"
          : "Automatic check",
    meta: { flags: o.flags, reasons: o.check?.reasons ?? [], summary: o.check?.summary ?? "" },
    at,
  });

export const notifyAuthor = (
  db: Db,
  a: Pick<Article, "authorId" | "slug" | "title">,
  data: { action: string; status: string; note?: string },
  at: Date,
  actorId?: string,
) =>
  notify(db, {
    userId: a.authorId,
    type: "moderation",
    actorId,
    data: { ...data, article: { slug: a.slug, title: a.title } },
    at,
  });

/** Cron job recheck-articles: asks the LLM again about posts that wait only for its answer. */
export async function recheckArticles(deps: AppDeps): Promise<JobResult> {
  const details = { published: 0, held: 0, failed: 0 };
  const result = () => ({
    job: "recheck-articles",
    processed: details.published + details.held,
    details,
  });
  if (!deps.env.publishVerify) return result();
  const startedAt = Date.now();
  const retryBefore = new Date(deps.now().getTime() - HALF_HOUR).toISOString();
  const rows = await deps.db
    .select()
    .from(s.articles)
    .where(
      and(
        eq(s.articles.status, "pending_review"),
        isNull(s.articles.deletedAt),
        sql`${s.articles.moderationFlags} = ${JSON.stringify([LLM_UNCHECKED])}::jsonb`,
        sql`coalesce(${s.articles.checkedAt}, '-infinity') < ${retryBefore}::timestamptz`,
      ),
    )
    .orderBy(asc(s.articles.checkedAt))
    .limit(BATCH);
  let failuresInARow = 0;
  for (const a of rows) {
    if (Date.now() - startedAt > TIME_BUDGET_MS || failuresInARow >= 3) break;
    let o: Outcome;
    try {
      o = outcomeOf(await askLlm(deps, a));
      failuresInARow = 0;
    } catch (err) {
      console.error("article recheck failed", a.id, err instanceof Error ? err.message : err);
      details.failed++;
      if (err instanceof AiQuotaError) break; // nothing answers until tomorrow
      failuresInARow++;
      await deps.db
        .update(s.articles)
        .set({ checkedAt: deps.now(), updatedAt: a.updatedAt })
        .where(and(eq(s.articles.id, a.id), unchanged(a)));
      continue;
    }
    const now = deps.now();
    await deps.db.transaction(async (tx) => {
      const db = tx as unknown as Db;
      const [saved] = await db
        .update(s.articles)
        .set({
          status: o.status,
          moderationFlags: o.flags,
          check: o.check,
          checkedAt: now,
          updatedAt: a.updatedAt,
          ...(o.status === "published" ? { publishedAt: a.publishedAt ?? now } : {}),
        })
        .where(and(eq(s.articles.id, a.id), unchanged(a)))
        .returning({ id: s.articles.id });
      // The author or an admin was faster: their version stands.
      if (!saved) return;
      details[o.status === "published" ? "published" : "held"]++;
      if (o.status !== "published") await logHeld(db, a.id, o, now);
      else await notifyAuthor(db, a, { action: "approve", status: o.status }, now);
    });
  }
  return result();
}

/** Still the row the LLM read: same text, still waiting. */
const unchanged = (a: Article) =>
  and(
    eq(s.articles.status, a.status),
    eq(s.articles.title, a.title),
    eq(s.articles.body, a.body),
    isNull(s.articles.deletedAt),
  );
