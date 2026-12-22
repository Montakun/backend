import { and, asc, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { schema as s } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import type { JobResult } from "../credit";
import { author } from "../prompts";
import { abusiveWords, llmFindsAbuse } from "./language";

export const FEEDBACK_KINDS = s.feedbackKind.enumValues;
export const FEEDBACK_STATUSES = s.feedbackStatus.enumValues;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

const HOUR = 3600_000;
/** Per account. Every message may reach the owner's inbox. */
const LIMITS = [
  [5, HOUR],
  [15, 24 * HOUR],
] as const;
/** Above this many messages mailed one by one within an hour, the rest go out as one digest. */
const MAILS_PER_HOUR = 10;
const DIGEST_SIZE = 50;
/** The hourly job leaves newer rows alone: the request that saved them is still working on them. */
const SETTLE_MS = 5 * 60_000;

type Row = typeof s.feedback.$inferSelect;

export async function createFeedback(
  deps: AppDeps,
  user: SessionUser,
  input: { kind: FeedbackKind; message: string; page?: string },
): Promise<Row> {
  // Checked before the limit, so rewording a refused message does not use it up.
  const words = abusiveWords(input.message);
  if (words.length)
    throw new ApiError(400, "BAD_REQUEST", "Please say it without insults or swear words", {
      reason: "abusive_language",
      words,
    });
  for (const [limit, windowMs] of LIMITS) {
    const r = await deps.rateLimiter.hit(`feedback:${windowMs}:${user.id}`, limit, windowMs);
    if (!r.ok)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Too much feedback at once, try again later",
        undefined,
        { "Retry-After": String(r.retryAfterS) },
      );
  }
  const [row] = await deps.db
    .insert(s.feedback)
    .values({
      userId: user.id,
      kind: input.kind,
      message: input.message,
      page: input.page ?? null,
      createdAt: deps.now(),
    })
    .returning();
  return row!;
}

/** Asks the LLM once per message. False = insulting: the row is set aside and not mailed. */
async function passesLanguageCheck(deps: AppDeps, row: Row): Promise<boolean> {
  if (row.checkedAt) return true;
  const abusive = await llmFindsAbuse(deps.ai, row.message);
  if (abusive === null) return true; // No verdict must not cost the owner a real message.
  await deps.db
    .update(s.feedback)
    .set({ checkedAt: deps.now(), ...(abusive ? { status: "flagged" as const } : {}) })
    .where(eq(s.feedback.id, row.id));
  return !abusive;
}

/**
 * After a message is saved (the sender does not wait for this): check its language, then mail it
 * to the owner. What fails here is picked up by the hourly job mail-feedback.
 */
export async function deliverFeedback(deps: AppDeps, row: Row, handle: string): Promise<void> {
  if (!(await passesLanguageCheck(deps, row)) || !deps.mailer.enabled) return;
  const [recent] = await deps.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(s.feedback)
    .where(gt(s.feedback.emailedAt, new Date(deps.now().getTime() - HOUR)));
  if ((recent?.n ?? 0) >= MAILS_PER_HOUR) return;
  await deps.mailer.send({
    subject: `[Montakun] ${KIND_VI[row.kind]} từ @${handle}`,
    text: `${entry(deps, row, handle)}\n\n${adminLink(deps)}`,
  });
  await markMailed(deps, [row.id]);
}

/** Cron job mail-feedback: everything not mailed yet, in one e-mail. */
export async function mailFeedback(deps: AppDeps): Promise<JobResult> {
  const job = "mail-feedback";
  if (!deps.mailer.enabled) return { job, processed: 0, details: { mail: "off" } };
  const rows = await deps.db
    .select({ row: s.feedback, handle: s.profiles.handle })
    .from(s.feedback)
    .innerJoin(s.profiles, eq(s.profiles.id, s.feedback.userId))
    .where(
      and(
        eq(s.feedback.status, "new"),
        isNull(s.feedback.emailedAt),
        lt(s.feedback.createdAt, new Date(deps.now().getTime() - SETTLE_MS)),
      ),
    )
    .orderBy(asc(s.feedback.createdAt))
    .limit(DIGEST_SIZE);
  const checked = await Promise.all(rows.map(({ row }) => passesLanguageCheck(deps, row)));
  const send = rows.filter((_, i) => checked[i]);
  if (send.length) {
    await deps.mailer.send({
      subject: `[Montakun] ${send.length} góp ý mới`,
      text: `${send.map(({ row, handle }) => entry(deps, row, handle)).join("\n\n----------\n\n")}\n\n${adminLink(deps)}`,
    });
    await markMailed(
      deps,
      send.map(({ row }) => row.id),
    );
  }
  return { job, processed: send.length, details: { flagged: rows.length - send.length } };
}

const markMailed = (deps: AppDeps, ids: string[]) =>
  deps.db
    .update(s.feedback)
    .set({ emailedAt: deps.now() })
    .where(sql`${s.feedback.id} in ${ids}`);

const KIND_VI: Record<FeedbackKind, string> = { bug: "Báo lỗi", idea: "Ý tưởng", other: "Góp ý" };

const adminLink = (deps: AppDeps) =>
  `Xem và đánh dấu đã xử lý: ${deps.env.SITE_URL}/vi/admin?view=feedback`;

function entry(deps: AppDeps, row: Row, handle: string): string {
  const site = deps.env.SITE_URL;
  const at = row.createdAt.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour12: false });
  return [
    `${KIND_VI[row.kind]} · @${handle} (${site}/vi/u/${handle})`,
    `Lúc: ${at} (giờ Việt Nam)`,
    ...(row.page ? [`Trang: ${site}${row.page}`] : []),
    "",
    row.message,
  ].join("\n");
}

export async function listFeedback(
  deps: AppDeps,
  status: FeedbackStatus,
  page: { cursor?: string; limit: number },
) {
  const c = decodeCursor(page.cursor, 2);
  const rows = await deps.db
    .select({
      f: s.feedback,
      cTs: sql<string>`${s.feedback.createdAt}::text`,
      id: s.profiles.id,
      handle: s.profiles.handle,
      displayName: s.profiles.displayName,
      avatarUrl: s.profiles.avatarUrl,
    })
    .from(s.feedback)
    .innerJoin(s.profiles, eq(s.profiles.id, s.feedback.userId))
    .where(
      and(
        eq(s.feedback.status, status),
        c
          ? sql`(${s.feedback.createdAt}, ${s.feedback.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(s.feedback.createdAt), desc(s.feedback.id))
    .limit(page.limit + 1);
  const slice = rows.slice(0, page.limit);
  const last = slice[slice.length - 1];
  return {
    items: slice.map((r) => ({
      id: r.f.id,
      kind: r.f.kind,
      message: r.f.message,
      page: r.f.page,
      status: r.f.status,
      createdAt: r.f.createdAt.toISOString(),
      author: author(r),
    })),
    nextCursor: rows.length > page.limit && last ? encodeCursor([last.cTs, last.f.id]) : null,
  };
}

export async function setFeedbackStatus(deps: AppDeps, id: string, status: "new" | "done") {
  const [row] = await deps.db
    .update(s.feedback)
    .set({ status })
    .where(eq(s.feedback.id, id))
    .returning({ status: s.feedback.status });
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such feedback");
  return row;
}
