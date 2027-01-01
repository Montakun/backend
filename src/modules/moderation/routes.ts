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
import { limitRequest } from "../../http/limits";
import type { AppEnv } from "../../http/types";
import { loadSettings, settingsPatchSchema } from "../settings";
import {
  adminComments,
  COMMENT_ACTIONS,
  COMMENT_QUEUES,
  commentAction,
  reportComment,
} from "./comments";
import { overview } from "./overview";
import {
  adminRevoke,
  auditLog,
  promptAction,
  queue,
  REPORT_REASONS,
  reportPrompt,
  toCsv,
  updateSettings,
  userAction,
} from "./service";

/** Built when it is used: the modules import each other, and the reasons may not be loaded yet. */
const reportSchema = () =>
  z.object({
    reason: z.enum(REPORT_REASONS),
    note: z.string().trim().max(1000).optional(),
    turnstileToken: z.string().max(4096).optional(),
  });

/** POST /api/comments/:id/report */
export const commentReportRoutes = new Hono<AppEnv>().post("/:id/report", async (c) => {
  const user = requireUser(c);
  const input = await body(c, reportSchema());
  await requireTurnstile(c, input.turnstileToken);
  await limitRequest(c, "report", user);
  return c.json(await reportComment(c.get("deps"), user, uuidParam(c), input), 201);
});

/** POST /api/prompts/:id/report */
export const reportRoutes = new Hono<AppEnv>().post("/:id/report", async (c) => {
  const user = requireUser(c);
  const input = await body(c, reportSchema());
  await requireTurnstile(c, input.turnstileToken);
  await limitRequest(c, "report", user);
  return c.json(await reportPrompt(c.get("deps"), user, uuidParam(c), input), 201);
});

const note = z.string().trim().max(1000).default("");

export const adminRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireAdmin(c);
    noStore(c);
    await next();
  })
  .get("/queue", async (c) => {
    const q = query(
      c,
      z.object({
        type: z.enum(["reports", "flagged", "milestone"]).default("reports"),
        ...pageQuery,
      }),
    );
    return c.json(await queue(c.get("deps"), requireAdmin(c), q.type, q));
  })
  .post("/prompts/:id/action", async (c) => {
    const input = await body(
      c,
      z.object({ action: z.enum(["approve", "hide", "remove", "restore"]), note }),
    );
    return c.json(
      await promptAction(c.get("deps"), requireAdmin(c), uuidParam(c), input.action, input.note),
    );
  })
  .get("/comments", async (c) => {
    const q = query(
      c,
      z.object({ queue: z.enum(COMMENT_QUEUES).default("reported"), ...pageQuery }),
    );
    return c.json(await adminComments(c.get("deps"), q.queue, q));
  })
  .post("/comments/:id/action", async (c) => {
    const input = await body(c, z.object({ action: z.enum(COMMENT_ACTIONS), note }));
    return c.json(
      await commentAction(c.get("deps"), requireAdmin(c), uuidParam(c), input.action, input.note),
    );
  })
  .post("/users/:id/action", async (c) => {
    const input = await body(c, z.object({ action: z.enum(["ban", "unban"]), note }));
    return c.json(
      await userAction(c.get("deps"), requireAdmin(c), uuidParam(c), input.action, input.note),
    );
  })
  .post("/credit/revoke", async (c) => {
    const input = await body(
      c,
      z.object({ promptId: z.uuid().optional(), userId: z.uuid().optional(), note }),
    );
    return c.json(await adminRevoke(c.get("deps"), requireAdmin(c), input));
  })
  /** GET /api/admin/overview: users, prompts by kind and status, activity of the last 14 days. */
  .get("/overview", async (c) => c.json(await overview(c.get("deps"))))
  .get("/audit", async (c) => {
    const q = query(c, z.object({ format: z.enum(["json", "csv"]).default("json"), ...pageQuery }));
    if (q.format === "csv") {
      const { items } = await auditLog(c.get("deps"), null);
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", 'attachment; filename="montakun-moderation-audit.csv"');
      return c.body(toCsv(items));
    }
    return c.json(await auditLog(c.get("deps"), q));
  })
  .get("/settings", async (c) => c.json(await loadSettings(c.get("deps").db)))
  .patch("/settings", async (c) => {
    const patch = await body(c, settingsPatchSchema);
    return c.json(await updateSettings(c.get("deps"), requireAdmin(c), patch));
  });
