import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { rowsOf, schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { revokeCredit } from "../credit";
import { author, cardsByIds, findPrompt, setPromptStatus, type CardWithStatus } from "../prompts";
import { loadSettings, saveSettings, type Settings } from "../settings";
import { notify, round1 } from "../social";
import { logModerationAction } from "./log";

const inTx = <T>(deps: AppDeps, fn: (db: Db) => Promise<T>) =>
  deps.db.transaction((t) => fn(t as unknown as Db));

export const REPORT_REASONS = [
  "spam",
  "nsfw",
  "deepfake",
  "copyright",
  "jailbreak",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/**
 * UC-PR-05: one report per user per ticket (409). When the open reports come from
 * `report_hide_threshold` (3) different people, the ticket is hidden and waits in the admin queue.
 */
export async function reportPrompt(
  deps: AppDeps,
  viewer: SessionUser,
  promptId: string,
  input: { reason: ReportReason; note?: string },
) {
  const p = await findPrompt(deps.db, promptId);
  if (!p || p.deletedAt || p.status !== "published")
    throw new ApiError(404, "NOT_FOUND", "No such ticket");
  if (p.authorId === viewer.id)
    throw new ApiError(400, "BAD_REQUEST", "You cannot report your own ticket");
  const now = deps.now();
  const threshold = (await loadSettings(deps.db)).report_hide_threshold;
  return inTx(deps, async (db) => {
    const [row] = await db
      .insert(s.reports)
      .values({
        reporterId: viewer.id,
        targetType: "prompt",
        targetId: promptId,
        reason: input.reason,
        note: input.note ?? null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: s.reports.id });
    if (!row) throw new ApiError(409, "CONFLICT", "You already reported this ticket");
    const [open] = await db
      .select({ n: sql<number>`count(distinct ${s.reports.reporterId})`.mapWith(Number) })
      .from(s.reports)
      .where(
        and(
          eq(s.reports.targetType, "prompt"),
          eq(s.reports.targetId, promptId),
          eq(s.reports.status, "open"),
        ),
      );
    if ((open?.n ?? 0) >= threshold) {
      await setPromptStatus(db, promptId, "hidden", now);
      await logModerationAction(db, {
        actorId: null,
        targetType: "prompt",
        targetId: promptId,
        action: "hide",
        reason: `Automatic: ${open!.n} reports`,
        at: now,
      });
      await notify(db, {
        userId: p.authorId,
        type: "moderation",
        promptId,
        data: { action: "hide", status: "hidden", reason: "reports" },
        at: now,
      });
    }
    return { id: row.id, status: "open" as const };
  });
}

// ---------------------------------------------------------------------------
// Admin queue
// ---------------------------------------------------------------------------
export interface QueueItem {
  prompt: CardWithStatus;
  reports: {
    reason: string;
    note?: string;
    reporter: ReturnType<typeof author>;
    createdAt: string;
  }[];
  validLikes: number;
}

export async function queue(
  deps: AppDeps,
  admin: SessionUser,
  type: "reports" | "flagged" | "milestone",
  page: { cursor?: string; limit: number },
) {
  const { db } = deps;
  const limit = page.limit;
  let ids: { id: string; k: string | number; cTs: string }[];
  if (type === "reports") {
    const c = decodeCursor(page.cursor, 2);
    ids = await rowsOf<{ id: string; k: string; cTs: string }>(
      db,
      sql`select r.target_id as id, max(r.created_at)::text as "cTs", max(r.created_at)::text as k
          from reports r join prompts p on p.id = r.target_id
          where r.target_type = 'prompt' and r.status = 'open' and p.deleted_at is null
          group by r.target_id
          ${c ? sql`having (max(r.created_at), r.target_id) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)` : sql``}
          order by max(r.created_at) desc, r.target_id desc
          limit ${limit + 1}`,
    );
  } else {
    const c = decodeCursor(page.cursor, 2);
    const col =
      type === "flagged" ? sql`coalesce(p.submitted_at, p.created_at)` : sql`p.published_at`;
    const where =
      type === "flagged"
        ? sql`p.status = 'pending_review' and p.deleted_at is null`
        : sql`p.status = 'published' and p.deleted_at is null
              and p.valid_like_score >= ${(await loadSettings(db)).like_milestones.reduce((m, x) => Math.max(m, x.validLikes), 0)}
              and not exists (select 1 from moderation_actions a
                where a.target_type = 'prompt' and a.target_id = p.id and a.action = 'approve')`;
    ids = await rowsOf<{ id: string; k: string; cTs: string }>(
      db,
      sql`select p.id, ${col}::text as "cTs", ${col}::text as k from prompts p
          where ${where} ${c ? sql`and (${col}, p.id) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)` : sql``}
          order by ${col} desc, p.id desc limit ${limit + 1}`,
    );
  }
  const more = ids.length > limit;
  const slice = ids.slice(0, limit);
  const promptIds = slice.map((r) => r.id);
  const [cards, reports, scores] = await Promise.all([
    cardsByIds(db, deps.storage, promptIds, admin.id),
    promptIds.length
      ? db
          .select({
            targetId: s.reports.targetId,
            reason: s.reports.reason,
            note: s.reports.note,
            createdAt: s.reports.createdAt,
            id: s.profiles.id,
            handle: s.profiles.handle,
            displayName: s.profiles.displayName,
            avatarUrl: s.profiles.avatarUrl,
          })
          .from(s.reports)
          .innerJoin(s.profiles, eq(s.profiles.id, s.reports.reporterId))
          .where(
            and(
              eq(s.reports.targetType, "prompt"),
              inArray(s.reports.targetId, promptIds),
              eq(s.reports.status, "open"),
            ),
          )
          .orderBy(desc(s.reports.createdAt))
      : Promise.resolve([]),
    promptIds.length
      ? db
          .select({ id: s.prompts.id, score: s.prompts.validLikeScore })
          .from(s.prompts)
          .where(inArray(s.prompts.id, promptIds))
      : Promise.resolve([]),
  ]);
  const scoreMap = new Map(scores.map((r) => [r.id, r.score]));
  const last = slice[slice.length - 1];
  return {
    items: slice
      .filter((r) => cards.has(r.id))
      .map((r): QueueItem => ({
        prompt: cards.get(r.id)!,
        reports: reports
          .filter((x) => x.targetId === r.id)
          .map((x) => ({
            reason: x.reason,
            ...(x.note ? { note: x.note } : {}),
            reporter: author(x),
            createdAt: x.createdAt.toISOString(),
          })),
        validLikes: round1(scoreMap.get(r.id) ?? 0),
      })),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------
const NEXT_STATUS = {
  approve: "published",
  hide: "hidden",
  remove: "removed",
  restore: "published",
} as const;

export async function promptAction(
  deps: AppDeps,
  admin: SessionUser,
  promptId: string,
  action: keyof typeof NEXT_STATUS,
  note: string,
) {
  const p = await findPrompt(deps.db, promptId);
  if (!p || p.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  if (action === "restore" && p.status !== "hidden" && p.status !== "removed")
    throw new ApiError(400, "BAD_REQUEST", "Only hidden or removed tickets can be restored");
  if (p.status === "draft") throw new ApiError(400, "BAD_REQUEST", "Drafts are not moderated");
  const status = NEXT_STATUS[action];
  const now = deps.now();
  return inTx(deps, async (db) => {
    await setPromptStatus(db, promptId, status, now);
    let credit: { revoked: number; clawedBack: number } | undefined;
    if (action === "remove") credit = await revokeCredit(db, { promptId }, note, now);
    const reporters = await db
      .update(s.reports)
      .set({ status: action === "approve" || action === "restore" ? "rejected" : "resolved" })
      .where(
        and(
          eq(s.reports.targetType, "prompt"),
          eq(s.reports.targetId, promptId),
          eq(s.reports.status, "open"),
        ),
      )
      .returning({ reporterId: s.reports.reporterId });
    await logModerationAction(db, {
      actorId: admin.id,
      targetType: "prompt",
      targetId: promptId,
      action,
      reason: note,
      meta: { from: p.status, to: status, ...(credit ? { credit } : {}) },
      at: now,
    });
    if (credit && (credit.revoked || credit.clawedBack))
      await logModerationAction(db, {
        actorId: admin.id,
        targetType: "prompt",
        targetId: promptId,
        action: "revoke_credit",
        reason: note,
        meta: credit,
        at: now,
      });
    for (const r of reporters)
      await notify(db, {
        userId: r.reporterId,
        type: "report_result",
        promptId,
        data: { action, status },
        at: now,
      });
    await notify(db, {
      userId: p.authorId,
      type: "moderation",
      actorId: admin.id,
      promptId,
      data: { action, status, note },
      at: now,
    });
    return { status };
  });
}

export async function userAction(
  deps: AppDeps,
  admin: SessionUser,
  userId: string,
  action: "ban" | "unban",
  note: string,
) {
  const [u] = await deps.db.select().from(s.profiles).where(eq(s.profiles.id, userId));
  if (!u || u.status === "deleted") throw new ApiError(404, "NOT_FOUND", "No such user");
  if (u.role === "admin") throw new ApiError(400, "BAD_REQUEST", "Admins cannot be banned");
  const status = action === "ban" ? ("banned" as const) : ("active" as const);
  await inTx(deps, async (db) => {
    await db.update(s.profiles).set({ status }).where(eq(s.profiles.id, userId));
    await logModerationAction(db, {
      actorId: admin.id,
      targetType: "user",
      targetId: userId,
      action,
      reason: note,
      at: deps.now(),
    });
  });
  return { status };
}

export async function adminRevoke(
  deps: AppDeps,
  admin: SessionUser,
  input: { promptId?: string; userId?: string; note: string },
) {
  if (!input.promptId && !input.userId)
    throw new ApiError(400, "BAD_REQUEST", "Give promptId or userId");
  const now = deps.now();
  return inTx(deps, async (db) => {
    const result = await revokeCredit(db, input, input.note, now);
    await logModerationAction(db, {
      actorId: admin.id,
      targetType: input.promptId ? "prompt" : "user",
      targetId: (input.promptId ?? input.userId)!,
      action: "revoke_credit",
      reason: input.note,
      meta: { ...result, ...(input.userId ? { userId: input.userId } : {}) },
      at: now,
    });
    return result;
  });
}

// ---------------------------------------------------------------------------
// Audit log and settings
// ---------------------------------------------------------------------------
export async function auditLog(deps: AppDeps, page: { cursor?: string; limit: number } | null) {
  const c = page ? decodeCursor(page.cursor, 2) : null;
  const rows = await deps.db
    .select({
      id: s.moderationActions.id,
      createdAt: s.moderationActions.createdAt,
      cTs: sql<string>`${s.moderationActions.createdAt}::text`,
      action: s.moderationActions.action,
      targetType: s.moderationActions.targetType,
      targetId: s.moderationActions.targetId,
      reason: s.moderationActions.reason,
      meta: s.moderationActions.meta,
      actorHandle: s.profiles.handle,
    })
    .from(s.moderationActions)
    .leftJoin(s.profiles, eq(s.profiles.id, s.moderationActions.actorId))
    .where(
      c
        ? sql`(${s.moderationActions.createdAt}, ${s.moderationActions.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
        : undefined,
    )
    .orderBy(desc(s.moderationActions.createdAt), desc(s.moderationActions.id))
    .limit(page ? page.limit + 1 : 10_000);
  const limit = page?.limit ?? rows.length;
  const more = rows.length > limit;
  const slice = rows.slice(0, limit);
  const last = slice[slice.length - 1];
  return {
    items: slice.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      actor: r.actorHandle ?? "system",
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason ?? "",
      meta: r.meta,
    })),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

const csvCell = (v: unknown) => {
  let t = typeof v === "string" ? v : JSON.stringify(v ?? "");
  // Keep spreadsheet apps from running formulas found in user text.
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replaceAll('"', '""')}"`;
};
export function toCsv(items: Awaited<ReturnType<typeof auditLog>>["items"]) {
  const head = ["created_at", "actor", "action", "target_type", "target_id", "reason", "meta"];
  const lines = items.map((i) =>
    [i.createdAt, i.actor, i.action, i.targetType, i.targetId, i.reason, i.meta]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...lines].join("\r\n") + "\r\n";
}

export async function updateSettings(deps: AppDeps, admin: SessionUser, patch: Partial<Settings>) {
  const before = await loadSettings(deps.db);
  await inTx(deps, async (db) => {
    await saveSettings(db, patch);
    await db.insert(s.adminAuditLog).values({
      actorId: admin.id,
      action: "settings.update",
      before: Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof Settings]])),
      after: patch,
    });
  });
  return loadSettings(deps.db);
}
