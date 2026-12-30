import { Hono } from "hono";
import { z } from "zod";
import {
  body,
  cacheFor,
  clientIp,
  noStore,
  pageQuery,
  query,
  requireTurnstile,
  requireUser,
  uuidParam,
} from "../../http/helpers";
import { limitRequest } from "../../http/limits";
import { describeError } from "../../http/log";
import { ApiError, type AppDeps, type AppEnv } from "../../http/types";
import { publicCard } from "./cards";
import {
  cardPage,
  createPrompt,
  createPromptSchema,
  deletePrompt,
  detail,
  feed,
  feedQuerySchema,
  latestSerial,
  models,
  findPublicPrompt,
  recordCopy,
  updatePrompt,
  updatePromptSchema,
} from "./service";
import {
  checkSkillFile,
  createSkill,
  listSkills,
  newSkillSchema,
  skillById,
  skillBySlug,
  skillPromptsWhere,
  skillsQuery,
} from "./skills";
import { translatePrompt } from "./translate";
import { resizePictures } from "./pictures";
import type { Db } from "../../db";

/** The author does not wait for it. What fails here is picked up by the hourly job. */
const resizeSoon = (deps: AppDeps, promptId: string) =>
  void resizePictures(deps, promptId).catch((err: unknown) =>
    console.error("resize after posting", describeError(err)),
  );

export const promptRoutes = new Hono<AppEnv>()
  /** GET /api/prompts: feed tabs new | top-week | following, filters, search, cursor. */
  .get("/", async (c) => {
    const q = query(c, feedQuerySchema, ["model"]);
    const page = await feed(c.get("deps"), c.get("user"), q);
    cacheFor(c);
    return c.json(page);
  })
  .get("/latest-serial", async (c) => {
    cacheFor(c);
    return c.json({ serial: await latestSerial(c.get("deps").db) });
  })
  .get("/models", async (c) => {
    cacheFor(c, 300);
    return c.json(await models(c.get("deps").db));
  })
  /** GET /api/prompts/:slug: detail; drafts only for their author; creditEarned only for the owner. */
  .get("/:slug", async (c) => {
    const user = c.get("user");
    const d = await detail(c.get("deps"), user, { slug: c.req.param("slug") });
    if (!d) throw new ApiError(404, "NOT_FOUND", "No such ticket");
    if (d.status !== "published") noStore(c);
    else cacheFor(c);
    return c.json(d);
  })
  .post("/", async (c) => {
    const user = requireUser(c);
    const input = await body(c, createPromptSchema);
    await requireTurnstile(c, input.turnstileToken);
    await limitRequest(c, "create", user);
    const deps = c.get("deps");
    const created = await createPrompt(deps, user, input);
    if (input.media?.length) resizeSoon(deps, created.id);
    return c.json(created, 201);
  })
  .patch("/:id", async (c) => {
    const user = requireUser(c);
    const input = await body(c, updatePromptSchema);
    noStore(c);
    const deps = c.get("deps");
    const updated = await updatePrompt(deps, user, uuidParam(c), input);
    if (input.media?.length) resizeSoon(deps, updated.id);
    return c.json(updated);
  })
  .delete("/:id", async (c) => {
    const user = requireUser(c);
    await deletePrompt(c.get("deps"), user, uuidParam(c));
    return c.body(null, 204);
  })
  .post("/:id/translation", async (c) => {
    noStore(c);
    return c.json(await translatePrompt(c, uuidParam(c)));
  })
  /** POST /api/prompts/:id/copy: counts a copy; anonymous allowed. */
  .post("/:id/copy", async (c) => {
    await body(c, z.object({ translated: z.boolean().optional() }));
    const deps = c.get("deps");
    const id = uuidParam(c);
    // Once an hour per visitor and ticket, so a script cannot push the number up.
    const who = c.get("user")?.id ?? `ip:${clientIp(c)}`;
    const first = await deps.rateLimiter.hit(`copy:${id}:${who}`, 1, 3_600_000);
    if (first.ok) await recordCopy(deps, id);
    else if (!(await findPublicPrompt(deps.db, id)))
      throw new ApiError(404, "NOT_FOUND", "No such ticket");
    return c.body(null, 204);
  });

export const skillRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const page = await listSkills(c.get("deps"), query(c, skillsQuery));
    cacheFor(c);
    return c.json(page);
  })
  .get("/:slug", async (c) => {
    const deps = c.get("deps");
    const skill = await skillBySlug(deps, c.get("user"), c.req.param("slug"));
    if (!skill) throw new ApiError(404, "NOT_FOUND", "No such skill");
    const q = query(
      c,
      z.object({
        cursor: z.string().max(500).optional(),
        limit: z.coerce.number().int().min(1).max(60).default(30),
      }),
    );
    const prompts = await cardPage(deps, c.get("user"), skillPromptsWhere(skill.id), q);
    cacheFor(c);
    return c.json({ skill, prompts: { ...prompts, items: prompts.items.map(publicCard) } });
  })
  /** GET /api/skills/:slug/prompts: the skill's tickets, one page at a time. */
  .get("/:slug/prompts", async (c) => {
    const deps = c.get("deps");
    const skill = await skillBySlug(deps, c.get("user"), c.req.param("slug"));
    if (!skill) throw new ApiError(404, "NOT_FOUND", "No such skill");
    const q = query(c, z.object(pageQuery));
    const page = await cardPage(deps, c.get("user"), skillPromptsWhere(skill.id), q);
    cacheFor(c);
    return c.json({ ...page, items: page.items.map(publicCard) });
  })
  .post("/", async (c) => {
    const user = requireUser(c);
    const deps = c.get("deps");
    const input = await body(c, newSkillSchema);
    await limitRequest(c, "skill", user);
    await checkSkillFile(deps, user, input, "");
    const row = await createSkill(deps, deps.db as Db, user, input);
    return c.json(await skillById(deps, row.id), 201);
  });
