import { Hono } from "hono";
import { z } from "zod";
import {
  body,
  cacheFor,
  noStore,
  pageQuery,
  query,
  requireTurnstile,
  requireUser,
  uuidParam,
} from "../../http/helpers";
import { ApiError, type AppEnv } from "../../http/types";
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
  recordCopy,
  updatePrompt,
  updatePromptSchema,
} from "./service";
import { reviewAfterPublish } from "../tryrun/service";
import {
  createSkill,
  listSkills,
  newSkillSchema,
  skillById,
  skillBySlug,
  skillPromptsWhere,
  skillsQuery,
} from "./skills";
import type { Db } from "../../db";

export const promptRoutes = new Hono<AppEnv>()
  /** GET /api/prompts: feed tabs new | top-week | following, filters, search, cursor. */
  .get("/", async (c) => {
    const q = query(c, feedQuerySchema);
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
    const deps = c.get("deps");
    const created = await createPrompt(deps, user, input);
    const review = await reviewAfterPublish(deps, user, created.id);
    return c.json(
      review ? { ...created, status: review.status, verification: review.verification } : created,
      201,
    );
  })
  .patch("/:id", async (c) => {
    const user = requireUser(c);
    const input = await body(c, updatePromptSchema);
    noStore(c);
    const deps = c.get("deps");
    const id = uuidParam(c);
    await updatePrompt(deps, user, id, input);
    // Going live or editing a live prompt: the LLM reads it again (a cached verdict is reused).
    await reviewAfterPublish(deps, user, id);
    return c.json((await detail(deps, user, { id }))!);
  })
  .delete("/:id", async (c) => {
    const user = requireUser(c);
    await deletePrompt(c.get("deps"), user, uuidParam(c));
    return c.body(null, 204);
  })
  /** POST /api/prompts/:id/copy: counts a copy; anonymous allowed. */
  .post("/:id/copy", async (c) => {
    await body(c, z.object({ translated: z.boolean().optional() }));
    await recordCopy(c.get("deps"), uuidParam(c));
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
    const skill = await skillBySlug(deps, c.req.param("slug"));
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
    const skill = await skillBySlug(deps, c.req.param("slug"));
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
    const row = await createSkill(deps, deps.db as Db, user, input);
    return c.json(await skillById(deps, row.id), 201);
  });
