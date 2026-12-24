import { Hono } from "hono";
import { z } from "zod";
import {
  body,
  cacheFor,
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
import { promptLangSchema } from "../../shared/core";
import { REPORT_REASONS } from "../moderation";
import {
  adminArticles,
  ARTICLE_ACTIONS,
  ARTICLE_QUEUES,
  articleAction,
  articleBySlug,
  createArticle,
  createArticleSchema,
  deleteArticle,
  listArticles,
  myWaitingArticles,
  reportArticle,
  updateArticle,
  updateArticleSchema,
} from "./service";

/** Mounted under /api/articles: blog posts about AI. */
export const articleRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const q = query(
      c,
      z.object({
        author: z.string().max(40).optional(),
        tag: z.string().trim().max(32).optional(),
        /** The reader's language: a post that has a version in it comes in that version. */
        locale: promptLangSchema.optional(),
        ...pageQuery,
      }),
    );
    const page = await listArticles(c.get("deps"), q);
    cacheFor(c);
    return c.json(page);
  })
  .post("/", async (c) => {
    const user = requireUser(c);
    const input = await body(c, createArticleSchema);
    await requireTurnstile(c, input.turnstileToken);
    return c.json(await createArticle(c.get("deps"), user, input), 201);
  })
  .get("/waiting", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await myWaitingArticles(c.get("deps"), user));
  })
  .get("/:slug", async (c) => {
    const { locale } = query(c, z.object({ locale: promptLangSchema.optional() }));
    const a = await articleBySlug(c.get("deps"), c.get("user"), c.req.param("slug"), locale);
    if (a.status === "published") cacheFor(c);
    else noStore(c);
    return c.json(a);
  })
  .patch("/:id", async (c) => {
    const user = requireUser(c);
    const input = await body(c, updateArticleSchema);
    return c.json(await updateArticle(c.get("deps"), user, uuidParam(c), input));
  })
  .delete("/:id", async (c) => {
    const user = requireUser(c);
    await deleteArticle(c.get("deps"), user, uuidParam(c));
    return c.body(null, 204);
  })
  .post("/:id/report", async (c) => {
    const user = requireUser(c);
    const input = await body(
      c,
      z.object({
        reason: z.enum(REPORT_REASONS),
        note: z.string().trim().max(1000).optional(),
        turnstileToken: z.string().max(4096).optional(),
      }),
    );
    await requireTurnstile(c, input.turnstileToken);
    await limitRequest(c, "report", user);
    return c.json(await reportArticle(c.get("deps"), user, uuidParam(c), input), 201);
  });

export const adminArticleRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireAdmin(c);
    noStore(c);
    await next();
  })
  .get("/", async (c) => {
    const q = query(
      c,
      z.object({ queue: z.enum(ARTICLE_QUEUES).default("pending"), ...pageQuery }),
    );
    return c.json(await adminArticles(c.get("deps"), q.queue, q));
  })
  .post("/:id/action", async (c) => {
    const input = await body(
      c,
      z.object({
        action: z.enum(ARTICLE_ACTIONS),
        note: z.string().trim().max(1000).default(""),
      }),
    );
    return c.json(
      await articleAction(c.get("deps"), requireAdmin(c), uuidParam(c), input.action, input.note),
    );
  });
