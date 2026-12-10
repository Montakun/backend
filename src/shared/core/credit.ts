/**
 * Credit ledger rules, SRS sheet "Cách tính" §10 and CSDL §17.
 * Credit is internal only: there is no conversion to money, no transfer, no withdrawal.
 * The ledger is append-only; these helpers only compute what a new row should be.
 */
/**
 * grant: Credit the system gives (the signup try-runs). refund: a spend given back when the
 * run it paid for failed.
 */
export const CREDIT_ENTRY_TYPES = [
  "reward",
  "purchase",
  "spend",
  "clawback",
  "expire",
  "grant",
  "refund",
] as const;
export type CreditEntryType = (typeof CREDIT_ENTRY_TYPES)[number];
export const CREDIT_STATUSES = ["pending", "available", "revoked"] as const;
export type CreditStatus = (typeof CREDIT_STATUSES)[number];

export interface CreditEntry {
  amount: number;
  type: CreditEntryType;
  status: CreditStatus;
}

export interface Milestone {
  validLikes: number;
  credit: number;
}

export interface CreditParams {
  milestones: readonly Milestone[];
  holdDays: number;
  userMonthlyCap: number;
  globalMonthlyBudget: number;
}

export const DEFAULT_CREDIT_PARAMS: CreditParams = {
  milestones: [
    { validLikes: 50, credit: 20 },
    { validLikes: 200, credit: 100 },
    { validLikes: 1_000, credit: 500 },
  ],
  holdDays: 14,
  userMonthlyCap: 1_000,
  globalMonthlyBudget: 50_000,
};

/** Milestones crossed when valid_like_score moves from `before` to `after` (first time only). */
export function crossedMilestones(
  before: number,
  after: number,
  params: CreditParams = DEFAULT_CREDIT_PARAMS,
): Milestone[] {
  return params.milestones.filter((m) => before < m.validLikes && after >= m.validLikes);
}

export function rewardIdempotencyKey(promptId: string, milestone: number): string {
  return `reward:${promptId}:${milestone}`;
}

export function availableAt(createdAt: Date, params: CreditParams = DEFAULT_CREDIT_PARAMS): Date {
  return new Date(createdAt.getTime() + params.holdDays * 86_400_000);
}

/**
 * Split a reward between what fits under this month's caps and what is deferred
 * to the 1st of next month.
 */
export function applyMonthlyCap(
  amount: number,
  grantedThisMonthUser: number,
  grantedThisMonthAll: number,
  params: CreditParams = DEFAULT_CREDIT_PARAMS,
): { grantNow: number; deferred: number } {
  const room = Math.max(
    0,
    Math.min(
      params.userMonthlyCap - grantedThisMonthUser,
      params.globalMonthlyBudget - grantedThisMonthAll,
    ),
  );
  const grantNow = Math.min(amount, room);
  return { grantNow, deferred: amount - grantNow };
}

/** Same numbers as the credit_balances view. Balance can be negative after a clawback. */
export function balances(entries: readonly CreditEntry[]): { available: number; pending: number } {
  let available = 0;
  let pending = 0;
  for (const e of entries) {
    if (e.status === "available") available += e.amount;
    else if (e.status === "pending") pending += e.amount;
  }
  return { available, pending };
}

/** Spending is blocked while the available balance cannot cover the cost. */
export function canSpend(available: number, cost: number): boolean {
  return cost > 0 && available >= cost;
}
