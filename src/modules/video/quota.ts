import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { vnDay, vnDayStart } from "../../shared/core";
import { loadSettings } from "../settings";

type Scope = (typeof s.quotaScope.enumValues)[number];
interface Limit {
  scope: Scope;
  id: string;
  limit: number;
}

const DAY_MS = 86_400_000;
const nextReset = (now: Date) => new Date(vnDayStart(now).getTime() + DAY_MS);

/** The person's own limit, then their team's: teams.daily_quota, or the site default. */
export async function quotaLimits(db: Db, userId: string): Promise<Limit[]> {
  const [settings, [me]] = await Promise.all([
    loadSettings(db),
    db
      .select({ teamId: s.profiles.teamId, teamQuota: s.teams.dailyQuota })
      .from(s.profiles)
      .leftJoin(s.teams, eq(s.teams.id, s.profiles.teamId))
      .where(eq(s.profiles.id, userId)),
  ]);
  const limits: Limit[] = [{ scope: "user", id: userId, limit: settings.user_daily_quota }];
  if (me?.teamId)
    limits.push({ scope: "team", id: me.teamId, limit: me.teamQuota ?? settings.team_daily_quota });
  return limits;
}

/**
 * Counts one clip against every limit, or throws QUOTA_EXCEEDED. Run it in the transaction that
 * creates the job: a refusal by the team limit then also undoes the count for the person.
 */
export async function takeQuota(tx: Db, limits: Limit[], now: Date): Promise<void> {
  const q = s.quotaCounters;
  for (const { scope, id, limit } of limits) {
    const [taken] =
      limit > 0
        ? await tx
            .insert(q)
            .values({ scope, scopeId: id, day: vnDay(now), used: 1 })
            .onConflictDoUpdate({
              target: [q.scope, q.scopeId, q.day],
              set: { used: sql`${q.used} + 1` },
              setWhere: lt(q.used, limit),
            })
            .returning()
        : [];
    if (taken) continue;
    const resetAt = nextReset(now);
    throw new ApiError(
      429,
      "QUOTA_EXCEEDED",
      scope === "team"
        ? "Your team has used all its clips for today"
        : "You have used all your clips for today",
      { scope, limit, resetAt: resetAt.toISOString() },
      { "Retry-After": String(Math.ceil((resetAt.getTime() - now.getTime()) / 1000)) },
    );
  }
}

/** Gives a clip back on the day it was counted. Run it in the transaction that fails the job. */
export async function returnQuota(
  tx: Db,
  job: Pick<typeof s.generationJobs.$inferSelect, "ownerId" | "teamId" | "createdAt">,
): Promise<void> {
  const q = s.quotaCounters;
  const scopes: [Scope, string | null][] = [
    ["user", job.ownerId],
    ["team", job.teamId],
  ];
  for (const [scope, id] of scopes)
    if (id)
      await tx
        .update(q)
        .set({ used: sql`${q.used} - 1` })
        .where(
          and(
            eq(q.scope, scope),
            eq(q.scopeId, id),
            eq(q.day, vnDay(job.createdAt)),
            gt(q.used, 0),
          ),
        );
}

/** What the viewer has left today, for the Generate panel. */
export async function quotaToday(deps: AppDeps, user: SessionUser) {
  const now = deps.now();
  const limits = await quotaLimits(deps.db, user.id);
  const rows = await deps.db
    .select()
    .from(s.quotaCounters)
    .where(
      and(
        eq(s.quotaCounters.day, vnDay(now)),
        inArray(
          s.quotaCounters.scopeId,
          limits.map((l) => l.id),
        ),
      ),
    );
  const status = (scope: Scope) => {
    const l = limits.find((x) => x.scope === scope);
    if (!l) return null;
    const used = rows.find((r) => r.scope === scope && r.scopeId === l.id)?.used ?? 0;
    return { limit: l.limit, used, remaining: Math.max(0, l.limit - used) };
  };
  return { user: status("user")!, team: status("team"), resetAt: nextReset(now).toISOString() };
}
