import { Hono } from "hono";
import { body, noStore, requireUser, uuidParam } from "../../http/helpers";
import type { AppEnv } from "../../http/types";
import { generateSchema, getJob, startJob } from "./jobs";
import { quotaToday } from "./quota";

export const generateRoutes = new Hono<AppEnv>()
  /** GET /api/generate: what the Generate panel shows before anything is sent. */
  .get("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json({ quota: await quotaToday(c.get("deps"), user) });
  })
  /** POST /api/generate: a new AI clip. 201 with the job, even when the provider refused it. */
  .post("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await startJob(c.get("deps"), user, await body(c, generateSchema)), 201);
  });

/** GET /api/jobs/:id: polled by the editor until the job is done, failed or canceled. */
export const jobRoutes = new Hono<AppEnv>().get("/:id", async (c) => {
  const user = requireUser(c);
  noStore(c);
  return c.json(await getJob(c.get("deps"), user, uuidParam(c)));
});
