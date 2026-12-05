import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, sql, type SQL } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import type { AppDeps, SessionUser } from "../../http/types";
import {
  applyMonthlyCap,
  availableAt,
  crossedMilestones,
  DEFAULT_LIKE_WEIGHT_PARAMS,
  likeWeight,
  rewardIdempotencyKey,
  vnMonth,
} from "../../shared/core";
import { addValidLikeScore } from "../prompts";
import { creditParams, loadSettings } from "../settings";
import { notify, round1 } from "../social";

const DAY = 86_400_000;
const inTx = <T>(deps: AppDeps, fn: (db: Db) => Promise<T>) =>
  deps.db.transaction((t) => fn(t as unknown as Db));

export interface JobResult {
  job: string;
  processed: number;
  details: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Cron 1: score likes ("Cách tính" §9)
// ---------------------------------------------------------------------------
export async function scoreLikes(deps: AppDeps, batch = 1000): Promise<JobResult> {
  const { db } = deps;
  const settings = await loadSettings(db);
  const params = {
    ...DEFAULT_LIKE_WEIGHT_PARAMS,
    minAccountAgeDays: settings.like_min_account_age_days,
  };
  const likes = await db
    .select({
      userId: s.likes.userId,
      promptId: s.likes.promptId,
      dwellMs: s.likes.dwellMs,
      createdAt: s.likes.createdAt,
      authorId: s.prompts.authorId,
      likerCreatedAt: s.profiles.createdAt,
      likerVerifiedAt: s.profiles.verifiedAt,
      likerStatus: s.profiles.status,
    })
    .from(s.likes)
    .innerJoin(s.prompts, eq(s.prompts.id, s.likes.promptId))
    .innerJoin(s.profiles, eq(s.profiles.id, s.likes.userId))
    .where(isNull(s.likes.weight))
    .orderBy(asc(s.likes.createdAt))
    .limit(batch);
  const reasons: Record<string, number> = {};
  let processed = 0;
  let addedScore = 0;
  for (const l of likes) {
    // 1-based position of this like among the liker's likes for the same creator in 30 days.
    const [pair] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(s.likes)
      .innerJoin(s.prompts, eq(s.prompts.id, s.likes.promptId))
      .where(
        and(
          eq(s.likes.userId, l.userId),
          eq(s.prompts.authorId, l.authorId),
          lte(s.likes.createdAt, l.createdAt),
          gt(s.likes.createdAt, new Date(l.createdAt.getTime() - 30 * DAY)),
        ),
      );
    const w = likeWeight(
      {
        likerAccountAgeDays: (l.createdAt.getTime() - l.likerCreatedAt.getTime()) / DAY,
        likerVerified: l.likerVerifiedAt !== null,
        likerBanned: l.likerStatus === "banned",
        isSelfLike: l.userId === l.authorId,
        dwellMs: l.dwellMs ?? 0,
        pairIndex: pair?.n ?? 1,
      },
      params,
    );
    const done = await inTx(deps, async (tx) => {
      const updated = await tx
        .update(s.likes)
        .set({ weight: w.weight, weightReason: w.reason })
        .where(
          and(
            eq(s.likes.userId, l.userId),
            eq(s.likes.promptId, l.promptId),
            isNull(s.likes.weight),
          ),
        )
        .returning({ id: s.likes.promptId });
      if (updated.length && w.weight > 0) await addValidLikeScore(tx, l.promptId, w.weight);
      return updated.length > 0;
    });
    if (!done) continue;
    processed++;
    addedScore += w.weight;
    const key = w.reason ?? "full";
    reasons[key] = (reasons[key] ?? 0) + 1;
  }
  return {
    job: "score-likes",
    processed,
    details: { reasons, addedValidLikes: round1(addedScore), more: likes.length === batch },
  };
}

// ---------------------------------------------------------------------------
// Cron 2: award milestones ("Cách tính" §10)
// ---------------------------------------------------------------------------
async function monthTotals(db: Db, userId: string, month: string) {
  const base = and(
    eq(s.creditLedger.type, "reward"),
    ne(s.creditLedger.status, "revoked"),
    sql`${s.creditLedger.source} ->> 'month' = ${month}`,
  );
  const [r] = await db
    .select({
      user: sql<number>`coalesce(sum(${s.creditLedger.amount}) filter (where ${s.creditLedger.userId} = ${userId}), 0)`.mapWith(
        Number,
      ),
      all: sql<number>`coalesce(sum(${s.creditLedger.amount}), 0)`.mapWith(Number),
    })
    .from(s.creditLedger)
    .where(base);
  return { user: r?.user ?? 0, all: r?.all ?? 0 };
}

/**
 * Rewards each milestone once per prompt (idempotency key reward:<promptId>:<milestone>).
 * Above the monthly user cap or global budget the reward is cut, not deferred (gap decision 5);
 * the cut is kept in the row's source. Unpublished, removed or banned authors' tickets earn nothing.
 */
export async function awardMilestones(deps: AppDeps): Promise<JobResult> {
  const { db } = deps;
  const now = deps.now();
  const params = creditParams(await loadSettings(db));
  const min = params.milestones[0]?.validLikes ?? Infinity;
  const month = vnMonth(now);
  const candidates = await db
    .select({ id: s.prompts.id, authorId: s.prompts.authorId, score: s.prompts.validLikeScore })
    .from(s.prompts)
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(
      and(
        eq(s.prompts.status, "published"),
        isNull(s.prompts.deletedAt),
        eq(s.profiles.status, "active"),
        sql`${s.prompts.validLikeScore} >= ${min}`,
      ),
    );
  let processed = 0;
  let credited = 0;
  let cut = 0;
  for (const p of candidates) {
    const crossed = crossedMilestones(-1, p.score, params);
    if (!crossed.length) continue;
    const keys = crossed.map((m) => rewardIdempotencyKey(p.id, m.validLikes));
    const existing = new Set(
      (
        await db
          .select({ key: s.creditLedger.idempotencyKey })
          .from(s.creditLedger)
          .where(inArray(s.creditLedger.idempotencyKey, keys))
      ).map((r) => r.key),
    );
    for (const m of crossed) {
      const key = rewardIdempotencyKey(p.id, m.validLikes);
      if (existing.has(key)) continue;
      const granted = await inTx(deps, async (tx) => {
        const totals = await monthTotals(tx, p.authorId, month);
        const { grantNow, deferred } = applyMonthlyCap(m.credit, totals.user, totals.all, params);
        const inserted = await tx
          .insert(s.creditLedger)
          .values({
            userId: p.authorId,
            amount: grantNow,
            type: "reward",
            // Nothing to hold when the cap cut the whole reward.
            status: grantNow > 0 ? "pending" : "available",
            availableAt: availableAt(now, params),
            idempotencyKey: key,
            source: {
              promptId: p.id,
              milestone: m.validLikes,
              month,
              reason: `Milestone ${m.validLikes} valid likes`,
              ...(deferred > 0 ? { cutByCap: deferred, fullAmount: m.credit } : {}),
            },
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: s.creditLedger.idempotencyKey })
          .returning({ id: s.creditLedger.id });
        if (!inserted.length) return null;
        await notify(tx, {
          userId: p.authorId,
          type: "like_milestone",
          promptId: p.id,
          // No Credit numbers outside /me and /credit/* (contract): the wallet shows the amount.
          data: { milestone: m.validLikes },
          at: now,
        });
        return { grantNow, deferred };
      });
      if (!granted) continue;
      processed++;
      credited += granted.grantNow;
      cut += granted.deferred;
    }
  }
  return { job: "award-milestones", processed, details: { credited, cutByCap: cut, month } };
}

// ---------------------------------------------------------------------------
// Cron 3: release pending Credit after the hold
// ---------------------------------------------------------------------------
export async function releaseCredit(deps: AppDeps): Promise<JobResult> {
  const now = deps.now();
  return inTx(deps, async (db) => {
    const rows = await db
      .update(s.creditLedger)
      .set({ status: "available" })
      .where(and(eq(s.creditLedger.status, "pending"), lte(s.creditLedger.availableAt, now)))
      .returning({ userId: s.creditLedger.userId, amount: s.creditLedger.amount });
    const perUser = new Map<string, number>();
    for (const r of rows) perUser.set(r.userId, (perUser.get(r.userId) ?? 0) + r.amount);
    for (const [userId, amount] of perUser)
      if (amount > 0) await notify(db, { userId, type: "credit_available", data: {}, at: now });
    return {
      job: "release-credit",
      processed: rows.length,
      details: { users: perUser.size, amount: [...perUser.values()].reduce((a, b) => a + b, 0) },
    };
  });
}

// ---------------------------------------------------------------------------
// Revoke (UC-PR-04): pending → revoked; available → negative clawback row (append-only)
// ---------------------------------------------------------------------------
export async function revokeCredit(
  db: Db,
  target: { promptId?: string; userId?: string },
  note: string,
  now: Date,
): Promise<{ revoked: number; clawedBack: number }> {
  const conds: SQL[] = [];
  if (target.promptId)
    conds.push(sql`${s.creditLedger.source} ->> 'promptId' = ${target.promptId}`);
  if (target.userId) conds.push(eq(s.creditLedger.userId, target.userId));
  if (!conds.length) return { revoked: 0, clawedBack: 0 };
  const match = and(...conds)!;
  const revokedRows = await db
    .update(s.creditLedger)
    .set({ status: "revoked" })
    .where(and(match, eq(s.creditLedger.status, "pending")))
    .returning({ amount: s.creditLedger.amount });
  const available = await db
    .select()
    .from(s.creditLedger)
    .where(
      and(
        match,
        eq(s.creditLedger.status, "available"),
        eq(s.creditLedger.type, "reward"),
        gt(s.creditLedger.amount, 0),
      ),
    );
  let clawedBack = 0;
  for (const row of available) {
    const inserted = await db
      .insert(s.creditLedger)
      .values({
        userId: row.userId,
        amount: -row.amount,
        type: "clawback",
        status: "available",
        idempotencyKey: `clawback:${row.id}`,
        source: {
          ledgerId: row.id,
          promptId: (row.source as { promptId?: string }).promptId,
          reason: `Clawback: ${note || "revoked by admin"}`,
        },
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: s.creditLedger.idempotencyKey })
      .returning({ id: s.creditLedger.id });
    if (inserted.length) clawedBack += row.amount;
  }
  return { revoked: revokedRows.reduce((a, r) => a + r.amount, 0), clawedBack };
}

/** Account deletion (gap decision 9): pending Credit is revoked, history kept. */
export async function revokePendingForUser(db: Db, userId: string) {
  await db
    .update(s.creditLedger)
    .set({ status: "revoked" })
    .where(and(eq(s.creditLedger.userId, userId), eq(s.creditLedger.status, "pending")));
}

export async function creditBalances(db: Db, userId: string) {
  const [r] = await db
    .select({
      available:
        sql<number>`coalesce(sum(${s.creditLedger.amount}) filter (where ${s.creditLedger.status} = 'available'), 0)`.mapWith(
          Number,
        ),
      pending:
        sql<number>`coalesce(sum(${s.creditLedger.amount}) filter (where ${s.creditLedger.status} = 'pending'), 0)`.mapWith(
          Number,
        ),
    })
    .from(s.creditLedger)
    .where(eq(s.creditLedger.userId, userId));
  return { available: r?.available ?? 0, pending: r?.pending ?? 0 };
}

// ---------------------------------------------------------------------------
// Wallet (UC-PR-06): view only, owner only
// ---------------------------------------------------------------------------
export async function wallet(
  deps: AppDeps,
  viewer: SessionUser,
  page: { cursor?: string; limit: number },
) {
  const { db } = deps;
  const now = deps.now();
  const settings = await loadSettings(db);
  const params = creditParams(settings);
  const month = vnMonth(now);
  const [bal, totals, mine] = await Promise.all([
    creditBalances(db, viewer.id),
    monthTotals(db, viewer.id, month),
    db
      .select({
        id: s.prompts.id,
        slug: s.prompts.slug,
        title: s.prompts.title,
        score: s.prompts.validLikeScore,
      })
      .from(s.prompts)
      .where(
        and(
          eq(s.prompts.authorId, viewer.id),
          eq(s.prompts.status, "published"),
          isNull(s.prompts.deletedAt),
        ),
      )
      .orderBy(desc(s.prompts.validLikeScore))
      .limit(10),
  ]);
  const c = decodeCursor(page.cursor, 2);
  const rows = await db
    .select({
      id: s.creditLedger.id,
      createdAt: s.creditLedger.createdAt,
      cTs: sql<string>`${s.creditLedger.createdAt}::text`,
      type: s.creditLedger.type,
      amount: s.creditLedger.amount,
      status: s.creditLedger.status,
      availableAt: s.creditLedger.availableAt,
      source: s.creditLedger.source,
    })
    .from(s.creditLedger)
    .where(
      and(
        eq(s.creditLedger.userId, viewer.id),
        c
          ? sql`(${s.creditLedger.createdAt}, ${s.creditLedger.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(s.creditLedger.createdAt), desc(s.creditLedger.id))
    .limit(page.limit + 1);
  const more = rows.length > page.limit;
  const slice = rows.slice(0, page.limit);
  const promptIds = [
    ...new Set(
      slice
        .map((r) => (r.source as { promptId?: string }).promptId)
        .filter((x): x is string => !!x),
    ),
  ];
  const prompts = promptIds.length
    ? await db
        .select({ id: s.prompts.id, slug: s.prompts.slug, title: s.prompts.title })
        .from(s.prompts)
        .where(inArray(s.prompts.id, promptIds))
    : [];
  const promptMap = new Map(prompts.map((p) => [p.id, p]));
  const last = slice[slice.length - 1];
  return {
    available: bal.available,
    pending: bal.pending,
    month: { earned: totals.user, cap: params.userMonthlyCap },
    nextMilestones: mine.map((p) => {
      const next = params.milestones.find((m) => m.validLikes > p.score);
      return {
        promptId: p.id,
        slug: p.slug,
        title: p.title,
        validLikes: round1(p.score),
        next: next ? { validLikes: next.validLikes, credit: next.credit } : null,
      };
    }),
    entries: {
      items: slice.map((r) => {
        const src = r.source as { promptId?: string; reason?: string };
        const p = src.promptId ? promptMap.get(src.promptId) : undefined;
        return {
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          type: r.type,
          amount: r.amount,
          status: r.status,
          ...(r.availableAt ? { availableAt: r.availableAt.toISOString() } : {}),
          reason: src.reason ?? r.type,
          ...(p ? { prompt: { slug: p.slug, title: p.title } } : {}),
        };
      }),
      nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
    },
  };
}
