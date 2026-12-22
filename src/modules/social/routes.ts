import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { schema as s } from "../../db";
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
import { limitRequest } from "../../http/limits";
import { ApiError, type AppEnv } from "../../http/types";
import { LIMITS } from "../../shared/core";
import { cardPage, listSkills, publicCard, skillsQuery } from "../prompts";
import {
  addComment,
  deleteComment,
  leaderboard,
  listComments,
  listNotifications,
  markRead,
  profile,
  profileByHandle,
  toggleFollow,
  toggleLike,
  toggleSave,
} from "./service";

/** Routes under /api/prompts/:id that belong to social: like, save, comments. */
export const promptSocialRoutes = new Hono<AppEnv>()
  .post("/:id/like", async (c) => {
    const user = requireUser(c);
    const { dwellMs } = await body(
      c,
      z.object({ dwellMs: z.number().min(0).max(86_400_000).default(0) }),
    );
    return c.json(await toggleLike(c.get("deps"), user, uuidParam(c), dwellMs));
  })
  .post("/:id/save", async (c) => {
    const user = requireUser(c);
    return c.json(await toggleSave(c.get("deps"), user, uuidParam(c)));
  })
  .get("/:id/comments", async (c) => {
    const q = query(c, z.object(pageQuery));
    const page = await listComments(c.get("deps"), c.get("user"), uuidParam(c), q);
    cacheFor(c, 15);
    return c.json(page);
  })
  .post("/:id/comments", async (c) => {
    const user = requireUser(c);
    const input = await body(
      c,
      z.object({
        body: z.string().trim().min(1).max(LIMITS.commentMaxChars),
        turnstileToken: z.string().max(4096).optional(),
      }),
    );
    await requireTurnstile(c, input.turnstileToken);
    await limitRequest(c, "comment", user);
    return c.json(await addComment(c.get("deps"), user, uuidParam(c), input.body), 201);
  });

export const commentRoutes = new Hono<AppEnv>().delete("/:id", async (c) => {
  const user = requireUser(c);
  await deleteComment(c.get("deps"), user, uuidParam(c));
  return c.body(null, 204);
});

export const userRoutes = new Hono<AppEnv>()
  .get("/:handle", async (c) => {
    const p = await profile(c.get("deps"), c.get("user"), c.req.param("handle"));
    cacheFor(c);
    return c.json(p);
  })
  .get("/:handle/prompts", async (c) => {
    const deps = c.get("deps");
    const viewer = c.get("user");
    const q = query(
      c,
      z.object({ tab: z.enum(["prompts", "saved", "skills"]).default("prompts"), ...pageQuery }),
    );
    const owner = await profileByHandle(deps.db, c.req.param("handle"));
    if (!owner) throw new ApiError(404, "NOT_FOUND", "No such user");
    if (q.tab === "skills") {
      const page = await listSkills(
        deps,
        skillsQuery.parse({ cursor: q.cursor, limit: q.limit }),
        sql`${s.skills.createdBy} = ${owner.id}`,
      );
      cacheFor(c);
      return c.json(page);
    }
    if (q.tab === "saved") {
      if (viewer?.id !== owner.id)
        throw new ApiError(403, "FORBIDDEN", "Saved tickets are private");
      const page = await cardPage(
        deps,
        viewer,
        sql`${s.prompts.id} in (select prompt_id from saves where user_id = ${owner.id})
          and ${s.prompts.status} = 'published' and ${s.prompts.deletedAt} is null`,
        q,
      );
      noStore(c);
      return c.json({ ...page, items: page.items.map(publicCard) });
    }
    const page = await cardPage(
      deps,
      viewer,
      sql`${s.prompts.authorId} = ${owner.id} and ${s.prompts.status} = 'published'
        and ${s.prompts.deletedAt} is null`,
      q,
    );
    cacheFor(c);
    return c.json({ ...page, items: page.items.map(publicCard) });
  })
  .post("/:handle/follow", async (c) => {
    const user = requireUser(c);
    await limitRequest(c, "follow", user);
    return c.json(await toggleFollow(c.get("deps"), user, c.req.param("handle")));
  });

export const leaderboardRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const { period } = query(c, z.object({ period: z.enum(["week", "month"]).default("week") }));
  const out = await leaderboard(c.get("deps"), period);
  cacheFor(c, 60);
  return c.json(out);
});

export const notificationRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await listNotifications(c.get("deps"), user, query(c, z.object(pageQuery))));
  })
  .post("/read", async (c) => {
    const user = requireUser(c);
    const { ids } = await body(c, z.object({ ids: z.array(z.uuid()).max(200).optional() }));
    return c.json(await markRead(c.get("deps"), user, ids));
  });
