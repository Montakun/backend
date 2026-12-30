import { eq, gte, inArray, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { ApiError, type AppDeps } from "../../http/types";
import { vnDayStart, vnMonth } from "../../shared/core";
import { loadSettings } from "../settings";

type Job = typeof s.generationJobs.$inferSelect;

/** The owner is told once when spending passes this share of the budget. */
const WARN_AT = 0.8;

/** Amounts are stored with 4 decimals; adding them as floats needs the same rounding. */
const usd = (n: number) => Math.round(n * 10_000) / 10_000;

/** One at a time: two requests must not both see the same last dollar. Held until commit. */
const lockBudget = (tx: Db) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('video_budget'))`);

/** 00:00 in Hà Nội on the first day of the month. */
const monthStart = (now: Date) => vnDayStart(new Date(`${vnMonth(now)}-01T12:00:00Z`));

async function spentUsd(db: Db, now: Date): Promise<number> {
  const [r] = await db
    .select({ total: sql`coalesce(sum(${s.usageLedger.actualUsd}), 0)`.mapWith(Number) })
    .from(s.usageLedger)
    .where(gte(s.usageLedger.createdAt, monthStart(now)));
  return r!.total;
}

/** What unfinished jobs will cost when they succeed. */
async function reservedUsd(db: Db): Promise<number> {
  const j = s.generationJobs;
  const [r] = await db
    .select({ total: sql`coalesce(sum(${j.estimateUsd}), 0)`.mapWith(Number) })
    .from(j)
    .where(inArray(j.status, ["queued", "running"]));
  return r!.total;
}

/**
 * Refuses a clip that could take this month's spending over budget_usd (design J01, J06). Run it in
 * the transaction that stores the job with its estimate, which then reserves the money. Free
 * providers go on when the budget is used up.
 */
export async function checkBudget(tx: Db, estimateUsd: number, now: Date): Promise<void> {
  if (estimateUsd <= 0) return;
  await lockBudget(tx);
  const { budget_usd } = await loadSettings(tx);
  const committed = (await spentUsd(tx, now)) + (await reservedUsd(tx));
  if (usd(committed + estimateUsd) > budget_usd)
    throw new ApiError(503, "BUDGET_EXCEEDED", "This month's budget for AI clips is used up");
}

/**
 * Books what a job cost. Run it in the transaction that ends the job, so it happens once. Returns
 * the amounts when this job took spending past the warning line, else null.
 */
export async function recordCost(tx: Db, job: Job, seconds: number, quality: string, now: Date) {
  const cost = Number(job.estimateUsd);
  await lockBudget(tx);
  const before = await spentUsd(tx, now);
  await tx.insert(s.usageLedger).values({
    jobId: job.id,
    ownerId: job.ownerId,
    teamId: job.teamId,
    provider: job.provider,
    model: job.model,
    quality,
    seconds,
    unitPriceUsd: String(usd(cost / seconds)),
    actualUsd: String(cost),
    createdAt: now,
  });
  await tx
    .update(s.generationJobs)
    .set({ actualUsd: String(cost) })
    .where(eq(s.generationJobs.id, job.id));

  const { budget_usd } = await loadSettings(tx);
  const spent = usd(before + cost);
  const line = usd(budget_usd * WARN_AT);
  return before < line && spent >= line ? { spent, budget: budget_usd } : null;
}

/** After commit: a mail that cannot be sent must not undo a finished clip. */
export async function warnOwner(
  deps: AppDeps,
  crossed: Awaited<ReturnType<typeof recordCost>>,
): Promise<void> {
  if (!crossed) return;
  const { spent, budget } = crossed;
  const text =
    `AI clips have cost ${spent.toFixed(2)} of ${budget.toFixed(2)} USD this month ` +
    `(${Math.round((spent / budget) * 100)}%). New clips from paid models are refused once the ` +
    `budget is used up, until next month. Change budget_usd in the settings to raise it.`;
  console.warn("video budget", text);
  try {
    await deps.mailer.send({
      subject: "Montakun Video: 80% of this month's AI budget is used",
      text,
    });
  } catch (err) {
    console.error("budget mail failed", err instanceof Error ? err.message : err);
  }
}
