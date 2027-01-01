import { Hono } from "hono";
import { z } from "zod";
import { body, noStore, query, requireUser } from "../../http/helpers";
import { ApiError, type AppEnv } from "../../http/types";
import { promptLangSchema } from "../../shared/core";
import { myPrompts, myPromptsQuery } from "../prompts";
import { deleteMe, devUsers, findByHandle, updateMe, viewerOf } from "./service";

const url = z
  .string()
  .max(500)
  .refine((u) => u.startsWith("/") || /^https:\/\//.test(u), "https URL or a path");

export const accountRoutes = new Hono<AppEnv>()
  /** GET /api/me: the signed-in viewer with their own Credit balance, or null. Never cached. */
  .get("/", async (c) => {
    noStore(c);
    const user = c.get("user");
    return c.json({
      viewer: user && user.status === "active" ? await viewerOf(c.get("deps"), user) : null,
    });
  })
  .patch("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    const patch = await body(
      c,
      z.object({
        handle: z
          .string()
          .regex(/^[a-z0-9_]{3,30}$/i, "3–30 letters, digits or _")
          .optional(),
        displayName: z.string().trim().min(1).max(60).optional(),
        bio: z.string().trim().max(500).optional(),
        links: z
          .array(z.object({ label: z.string().trim().min(1).max(40), url: z.url().max(500) }))
          .max(5)
          .optional(),
        avatarUrl: url.nullable().optional(),
        coverUrl: url.nullable().optional(),
        locale: promptLangSchema.optional(),
        /** Tell me when Montakun Video opens. */
        videoNews: z.boolean().optional(),
      }),
    );
    return c.json({ viewer: await updateMe(c.get("deps"), user, patch) });
  })
  .delete("/", async (c) => {
    const user = requireUser(c);
    const { confirmHandle } = await body(c, z.object({ confirmHandle: z.string().max(40) }));
    await deleteMe(c.get("deps"), user, confirmHandle);
    c.get("deps").auth.signOut(c);
    return c.body(null, 204);
  })
  .get("/prompts", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await myPrompts(c.get("deps"), user, query(c, myPromptsQuery)));
  });

/** Dev sign-in (AUTH_MODE=dev only; 404 otherwise). */
export const devRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    if (c.get("deps").auth.mode !== "dev") throw new ApiError(404, "NOT_FOUND", "No such endpoint");
    noStore(c);
    await next();
  })
  .post("/sign-in", async (c) => {
    const deps = c.get("deps");
    const { handle } = await body(c, z.object({ handle: z.string().min(1).max(40) }));
    const p = await findByHandle(deps.db, handle);
    if (!p || p.status === "deleted") throw new ApiError(404, "NOT_FOUND", "No such user");
    if (p.status !== "active") throw new ApiError(403, "FORBIDDEN", "This account is banned");
    await deps.auth.signIn(c, p.id);
    return c.json({
      viewer: await viewerOf(deps, {
        id: p.id,
        handle: p.handle,
        displayName: p.displayName,
        avatarUrl: p.avatarUrl,
        role: p.role,
        status: p.status,
        locale: p.locale,
        videoNews: p.videoNewsAt !== null,
      }),
    });
  })
  .post("/sign-out", (c) => {
    c.get("deps").auth.signOut(c);
    return c.body(null, 204);
  })
  .get("/users", async (c) => c.json(await devUsers(c.get("deps").db)));
