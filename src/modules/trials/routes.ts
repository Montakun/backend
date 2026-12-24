import { Hono } from "hono";
import { body, noStore, requireUser, uuidParam } from "../../http/helpers";
import { limitRequest } from "../../http/limits";
import type { AppEnv } from "../../http/types";
import { reportTrial, reportTrialSchema, withdrawTrial } from "./service";

/** Mounted under /api/prompts: the viewer's report after running a prompt themselves. */
export const promptTrialRoutes = new Hono<AppEnv>()
  .post("/:id/trial", async (c) => {
    const user = requireUser(c);
    noStore(c);
    const input = await body(c, reportTrialSchema);
    await limitRequest(c, "trial", user);
    return c.json(await reportTrial(c.get("deps"), user, uuidParam(c), input));
  })
  .delete("/:id/trial", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await withdrawTrial(c.get("deps"), user, uuidParam(c)));
  });
