import { and, eq, gte, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { ApiError, type AppDeps } from "../../http/types";
import { vnDayStart, vnMonth } from "../../shared/core";
import { loadSettings } from "../settings";
import { creditBalances } from "./service";

/**
 * Try-run Credit (backlog 2026-12-07 item 2): accounts start with `signup_credit` (3) through
 * the profiles trigger, each try-run spends `try_run_cost` (1), a failed run is refunded, and a
 * shared prompt the system verifies as valid earns `share_reward_credit`.
 * Every write is one append-only ledger row with an idempotency key, so retries are safe.
 * Credit is internal only: never converted to money, transferred or withdrawn.
 */

const inTx = <T>(deps: AppDeps, fn: (db: Db) => Promise<T>) =>
  deps.db.transaction((t) => fn(t as unknown as Db));

/** Serialises Credit writes of one user: concurrent try-runs cannot both pass the balance check. */
async function lockUser(db: Db, userId: string) {
  const [row] = await db
    .select({ id: s.profiles.id, status: s.profiles.status })
    .from(s.profiles)
    .where(eq(s.profiles.id, userId))
    .for("update");
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such user");
  return row;
}

async function byKey(db: Db, key: string) {
  const [row] = await db
    .select()
    .from(s.creditLedger)
    .where(eq(s.creditLedger.idempotencyKey, key));
  return row;
}

export interface SpendResult {
  ledgerId: string;
  cost: number;
  /** Available balance after the spend. */
  available: number;
  /** false when this key was already spent (a retry): nothing new was taken. */
  charged: boolean;
}

/**
 * Takes the price of one try-run. `key` names the run (e.g. `tryrun:<runId>`); the same key
 * never charges twice. Throws 402 INSUFFICIENT_CREDIT when the available balance is short.
 */
export async function spendCredit(
  deps: AppDeps,
  input: {
    userId: string;
    key: string;
    reason?: string;
    source?: Record<string, unknown>;
    /** Price in Credit; defaults to try_run_cost. */
    cost?: number;
  },
): Promise<SpendResult> {
  const now = deps.now();
  const cost = input.cost ?? (await loadSettings(deps.db)).try_run_cost;
  return inTx(deps, async (db) => {
    const user = await lockUser(db, input.userId);
    const ledgerKey = `spend:${input.key}`;
    const prior = await byKey(db, ledgerKey);
    if (prior) {
      const { available } = await creditBalances(db, input.userId);
      return { ledgerId: prior.id, cost: -prior.amount, available, charged: false };
    }
    if (user.status !== "active") throw new ApiError(403, "FORBIDDEN", "Account is not active");
    const { available } = await creditBalances(db, input.userId);
    if (available < cost)
      throw new ApiError(402, "INSUFFICIENT_CREDIT", "Not enough Credit for a try-run", {
        available,
        cost,
      });
    const [row] = await db
      .insert(s.creditLedger)
      .values({
        userId: input.userId,
        amount: -cost,
        type: "spend",
        status: "available",
        idempotencyKey: ledgerKey,
        source: { ...input.source, key: input.key, reason: input.reason ?? "Try-run" },
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: s.creditLedger.id });
    return { ledgerId: row!.id, cost, available: available - cost, charged: true };
  });
}

/** Gives back a spend whose run failed. Once per key; a key never spent refunds nothing. */
export async function refundCredit(
  deps: AppDeps,
  input: { userId: string; key: string; reason?: string },
): Promise<{ refunded: number }> {
  const now = deps.now();
  return inTx(deps, async (db) => {
    await lockUser(db, input.userId);
    const spend = await byKey(db, `spend:${input.key}`);
    if (!spend || spend.userId !== input.userId || spend.amount >= 0) return { refunded: 0 };
    const inserted = await db
      .insert(s.creditLedger)
      .values({
        userId: input.userId,
        amount: -spend.amount,
        type: "refund",
        status: "available",
        idempotencyKey: `refund:${input.key}`,
        source: { key: input.key, ledgerId: spend.id, reason: input.reason ?? "Try-run failed" },
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: s.creditLedger.idempotencyKey })
      .returning({ id: s.creditLedger.id });
    return { refunded: inserted.length ? -spend.amount : 0 };
  });
}

export type ShareVerdict = "valid" | "invalid" | "error";

export interface ShareRewardResult {
  granted: boolean;
  amount: number;
  /** Why nothing was granted, or "granted". Plain words for the author. */
  reason:
    | "granted"
    | "not_valid"
    | "already_rewarded"
    | "not_published"
    | "author_inactive"
    | "daily_cap"
    | "disabled";
}

/**
 * Hook for the prompt verifier: call it after a verdict is saved. A valid, published prompt of
 * an active author earns `share_reward_credit` once per prompt, available at once, at most
 * `share_reward_daily_cap` rewards per author per Hà Nội day. Removing the prompt later claws
 * the reward back through revokeCredit (the row's source carries promptId).
 */
export async function rewardVerifiedShare(
  deps: AppDeps,
  input: { promptId: string; verdict: ShareVerdict; reason?: string; model?: string },
): Promise<ShareRewardResult> {
  const no = (reason: ShareRewardResult["reason"]): ShareRewardResult => ({
    granted: false,
    amount: 0,
    reason,
  });
  if (input.verdict !== "valid") return no("not_valid");
  const now = deps.now();
  const settings = await loadSettings(deps.db);
  const amount = settings.share_reward_credit;
  if (amount <= 0) return no("disabled");
  const [p] = await deps.db
    .select({
      authorId: s.prompts.authorId,
      status: s.prompts.status,
      deletedAt: s.prompts.deletedAt,
    })
    .from(s.prompts)
    .where(eq(s.prompts.id, input.promptId));
  if (!p || p.status !== "published" || p.deletedAt) return no("not_published");
  const key = `share:${input.promptId}`;
  return inTx(deps, async (db) => {
    const author = await lockUser(db, p.authorId);
    if (author.status !== "active") return no("author_inactive");
    if (await byKey(db, key)) return no("already_rewarded");
    const [today] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(s.creditLedger)
      .where(
        and(
          eq(s.creditLedger.userId, p.authorId),
          eq(s.creditLedger.type, "reward"),
          sql`${s.creditLedger.source} ->> 'kind' = 'share'`,
          gte(s.creditLedger.createdAt, vnDayStart(now)),
        ),
      );
    if ((today?.n ?? 0) >= settings.share_reward_daily_cap) return no("daily_cap");
    await db.insert(s.creditLedger).values({
      userId: p.authorId,
      amount,
      type: "reward",
      status: "available",
      idempotencyKey: key,
      source: {
        kind: "share",
        promptId: input.promptId,
        month: vnMonth(now),
        reason: "Shared prompt verified",
        ...(input.model ? { model: input.model } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    return { granted: true, amount, reason: "granted" as const };
  });
}
