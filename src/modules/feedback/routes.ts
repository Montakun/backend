import { Hono } from "hono";
import { z } from "zod";
import {
  body,
  noStore,
  pageQuery,
  query,
  requireAdmin,
  requireTurnstile,
  requireUser,
  uuidParam,
} from "../../http/helpers";
import { describeError } from "../../http/log";
import type { AppEnv } from "../../http/types";
import {
  createFeedback,
  deliverFeedback,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  listFeedback,
  setFeedbackStatus,
} from "./service";

/** POST /api/feedback: a signed-in person writes to the admin about the site. */
export const feedbackRoutes = new Hono<AppEnv>().post("/", async (c) => {
  const user = requireUser(c);
  const input = await body(
    c,
    z.object({
      kind: z.enum(FEEDBACK_KINDS),
      message: z.string().trim().min(10).max(2000),
      /** A path on this site: it becomes a link in the admin page and the e-mail. */
      page: z
        .string()
        .max(300)
        .regex(/^\/(?![/\\])[^\s\\]*$/)
        .optional(),
      turnstileToken: z.string().max(4096).optional(),
    }),
  );
  await requireTurnstile(c, input.turnstileToken);
  const deps = c.get("deps");
  const row = await createFeedback(deps, user, input);
  // The LLM and the mail take seconds; the message is safe in the database already.
  void deliverFeedback(deps, row, user.handle).catch((err: unknown) =>
    console.error("feedback delivery failed, the hourly job retries", describeError(err)),
  );
  return c.json({ id: row.id }, 201);
});

export const adminFeedbackRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireAdmin(c);
    noStore(c);
    await next();
  })
  .get("/", async (c) => {
    const q = query(
      c,
      z.object({ status: z.enum(FEEDBACK_STATUSES).default("new"), ...pageQuery }),
    );
    return c.json(await listFeedback(c.get("deps"), q.status, q));
  })
  .patch("/:id", async (c) => {
    const { status } = await body(c, z.object({ status: z.enum(["new", "done"]) }));
    return c.json(await setFeedbackStatus(c.get("deps"), uuidParam(c), status));
  });
