import { Hono } from "hono";
import type { AppEnv } from "../../http/types";

export const accountRoutes = new Hono<AppEnv>()
  /** GET /api/me: the signed-in viewer with their own Credit balance, or null. Never cached. */
  .get("/", async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ viewer: await c.get("services").viewer() });
  });
