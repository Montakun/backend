import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { author, bumpCounter } from "../prompts";
import { loadSettings } from "../settings";
import { notify } from "../social";
import { logModerationAction } from "./log";
import type { ReportReason } from "./service";

/**
 * Reports of comments, by the rules for prompts and blog posts: one report per person, hidden after
 * `report_hide_threshold` of them, and an admin decides.
 */
const EXCERPT = 80;

type Comment = typeof s.comments.$inferSelect;

async function findComment(db: Db, id: string) {
  const [r] = await db
    .select({ c: s.comments, p: { slug: s.prompts.slug, status: s.prompts.status } })
    .from(s.comments)
    .innerJoin(s.prompts, eq(s.prompts.id, s.comments.promptId))
    .where(and(eq(s.comments.id, id), isNull(s.comments.deletedAt), isNull(s.prompts.deletedAt)));
  return r ?? null;
}

/** Shows or hides a comment and keeps the count on the prompt right. False: nothing to change. */
async function setHidden(db: Db, c: Comment, hidden: boolean): Promise<boolean> {
  const [changed] = await db
    .update(s.comments)
    .set({ hidden })
    .where(
      and(eq(s.comments.id, c.id), eq(s.comments.hidden, !hidden), isNull(s.comments.deletedAt)),
    )
    .returning({ id: s.comments.id });
  if (changed) await bumpCounter(db, c.promptId, "commentCount", hidden ? -1 : 1);
  return Boolean(changed);
}

/** What a notification says about the comment, so that it does not read as one about the prompt. */
const about = (c: Comment) => ({ comment: { id: c.id, excerpt: c.body.slice(0, EXCERPT) } });

export async function reportComment(
  deps: AppDeps,
  viewer: SessionUser,
  id: string,
  input: { reason: ReportReason; note?: string },
) {
  const found = await findComment(deps.db, id);
  if (!found || found.c.hidden || found.p.status !== "published")
    throw new ApiError(404, "NOT_FOUND", "No such comment");
  const { c } = found;
  if (c.authorId === viewer.id)
    throw new ApiError(400, "BAD_REQUEST", "You cannot report your own comment");
  const now = deps.now();
  const threshold = (await loadSettings(deps.db)).report_hide_threshold;
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [row] = await db
      .insert(s.reports)
      .values({
        reporterId: viewer.id,
        targetType: "comment",
        targetId: id,
        reason: input.reason,
        note: input.note ?? null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: s.reports.id });
    if (!row) throw new ApiError(409, "CONFLICT", "You already reported this comment");
    const open = await openReports(db, [id]);
    if (open.length >= threshold && (await setHidden(db, c, true))) {
      await logModerationAction(db, {
        actorId: null,
        targetType: "comment",
        targetId: id,
        action: "hide",
        reason: `Automatic: ${open.length} reports`,
        at: now,
      });
      await notify(db, {
        userId: c.authorId,
        type: "moderation",
        promptId: c.promptId,
        data: { action: "hide", status: "hidden", reason: "reports", ...about(c) },
        at: now,
      });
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
        eq(s.reports.targetType, "comment"),
        inArray(s.reports.targetId, ids),
        eq(s.reports.status, "open"),
      ),
    )
    .orderBy(desc(s.reports.createdAt));

export const COMMENT_QUEUES = ["reported", "hidden"] as const;
export type CommentQueue = (typeof COMMENT_QUEUES)[number];

const hasOpenReport = sql`exists (select 1 from reports r
  where r.target_type = 'comment' and r.target_id = ${s.comments.id} and r.status = 'open')`;

/** reported: waiting for a decision, hidden by three reports or not. hidden: decided, or both. */
export async function adminComments(
  deps: AppDeps,
  queue: CommentQueue,
  page: { cursor?: string; limit: number },
) {
  const c = decodeCursor(page.cursor, 2);
  const rows = await deps.db
    .select({
      id: s.comments.id,
      body: s.comments.body,
      hidden: s.comments.hidden,
      createdAt: s.comments.createdAt,
      cTs: sql<string>`${s.comments.createdAt}::text`,
      slug: s.prompts.slug,
      title: s.prompts.title,
      authorId: s.profiles.id,
      handle: s.profiles.handle,
      displayName: s.profiles.displayName,
      avatarUrl: s.profiles.avatarUrl,
    })
    .from(s.comments)
    .innerJoin(s.prompts, eq(s.prompts.id, s.comments.promptId))
    .innerJoin(s.profiles, eq(s.profiles.id, s.comments.authorId))
    .where(
      and(
        isNull(s.comments.deletedAt),
        queue === "hidden" ? eq(s.comments.hidden, true) : hasOpenReport,
        c
          ? sql`(${s.comments.createdAt}, ${s.comments.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(s.comments.createdAt), desc(s.comments.id))
    .limit(page.limit + 1);
  const slice = rows.slice(0, page.limit);
  const last = slice[slice.length - 1];
  const reports = slice.length
    ? await openReports(
        deps.db,
        slice.map((r) => r.id),
      )
    : [];
  return {
    items: slice.map((r) => ({
      id: r.id,
      body: r.body,
      status: r.hidden ? ("hidden" as const) : ("published" as const),
      createdAt: r.createdAt.toISOString(),
      author: author({ ...r, id: r.authorId }),
      prompt: { slug: r.slug, title: r.title },
      reports: reports
        .filter((x) => x.targetId === r.id)
        .map((x) => ({
          reason: x.reason,
          ...(x.note ? { note: x.note } : {}),
          reporter: author({ ...x, id: x.reporterId }),
          createdAt: x.createdAt.toISOString(),
        })),
    })),
    nextCursor: rows.length > page.limit && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

export const COMMENT_ACTIONS = ["approve", "hide", "restore"] as const;

/** approve keeps a reported comment (and shows it again if three reports hid it). */
export async function commentAction(
  deps: AppDeps,
  admin: SessionUser,
  id: string,
  action: (typeof COMMENT_ACTIONS)[number],
  note: string,
) {
  const found = await findComment(deps.db, id);
  if (!found) throw new ApiError(404, "NOT_FOUND", "No such comment");
  const { c } = found;
  const status = action === "hide" ? ("hidden" as const) : ("published" as const);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const changed = await setHidden(db, c, status === "hidden");
    const closed = await db
      .update(s.reports)
      .set({ status: status === "hidden" ? "resolved" : "rejected" })
      .where(
        and(
          eq(s.reports.targetType, "comment"),
          eq(s.reports.targetId, id),
          eq(s.reports.status, "open"),
        ),
      )
      .returning({ reporterId: s.reports.reporterId });
    await logModerationAction(db, {
      actorId: admin.id,
      targetType: "comment",
      targetId: id,
      action,
      reason: note,
      meta: { from: c.hidden ? "hidden" : "published", to: status },
      at: now,
    });
    for (const r of closed)
      await notify(db, {
        userId: r.reporterId,
        type: "report_result",
        promptId: c.promptId,
        data: { action, status, ...about(c) },
        at: now,
      });
    if (changed)
      await notify(db, {
        userId: c.authorId,
        type: "moderation",
        actorId: admin.id,
        promptId: c.promptId,
        data: { action, status, note, ...about(c) },
        at: now,
      });
    return { status };
  });
}
