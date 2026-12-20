import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { noStore, pageQuery, query, requireUser } from "../../http/helpers";
import { ApiError, type AppDeps, type AppEnv, type Ctx } from "../../http/types";
import { awardMilestones, releaseCredit, scoreLikes, wallet, type JobResult } from "./service";

export const creditRoutes = new Hono<AppEnv>().get("/wallet", async (c) => {
  const user = requireUser(c);
  noStore(c);
  return c.json(await wallet(c.get("deps"), user, query(c, z.object(pageQuery))));
});

/**
 * Cron auth: Authorization: Bearer CRON_SECRET. Without a secret the jobs run only in dev
 * sign-in mode on a machine that is not deployed (local, tests); otherwise they are refused.
 * A deployed demo (NODE_ENV=production + ALLOW_DEV_AUTH=1) still needs CRON_SECRET.
 */
function requireCron(c: Ctx) {
  const { env } = c.get("deps");
  const secret = env.CRON_SECRET;
  if (!secret) {
    if (env.AUTH_MODE === "dev" && !env.deployed) return;
    throw new ApiError(401, "UNAUTHENTICATED", "CRON_SECRET is not configured");
  }
  const got = /^Bearer\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    throw new ApiError(401, "UNAUTHENTICATED", "Bad cron token");
}

const jobs: Record<string, (deps: AppDeps) => Promise<JobResult>> = {
  "score-likes": scoreLikes,
  "award-milestones": awardMilestones,
  "release-credit": releaseCredit,
};

/** Jobs of other modules: called by name only, never by "all" (Credit jobs stay alone there). */
const extraJobs: Record<string, (deps: AppDeps) => Promise<JobResult>> = {};

/** Lets another module add a job to /internal/cron/:job without an import cycle. */
export function registerCronJob(name: string, run: (deps: AppDeps) => Promise<JobResult>) {
  extraJobs[name] = run;
}

/** POST /api/internal/cron/:job (Vercel Cron sends GET, so both are accepted). */
export const cronRoutes = new Hono<AppEnv>().on(["GET", "POST"], "/:job", async (c) => {
  requireCron(c);
  noStore(c);
  const deps = c.get("deps");
  const job = c.req.param("job");
  if (job === "all") {
    const details: JobResult[] = [];
    for (const run of Object.values(jobs)) details.push(await run(deps));
    return c.json({
      job: "all",
      processed: details.reduce((a, d) => a + d.processed, 0),
      details,
    });
  }
  const run = jobs[job] ?? extraJobs[job];
  if (!run) throw new ApiError(404, "NOT_FOUND", "No such job");
  return c.json(await run(deps));
});
