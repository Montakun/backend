import { Hono } from "hono";
import { body, noStore } from "../../http/helpers";
import { limitRequest } from "../../http/limits";
import type { AppEnv } from "../../http/types";
import { ask, askSchema, askUsage } from "./service";

/** Mounted under /api/ask: the assistant that suggests prompts and skills. */
export const askRoutes = new Hono<AppEnv>()
  .get("/usage", async (c) => {
    noStore(c);
    return c.json(await askUsage(c.get("deps"), c.get("user")));
  })
  .post("/", async (c) => {
    noStore(c);
    const input = await body(c, askSchema);
    await limitRequest(c, "ask", c.get("user"));
    return c.json(await ask(c.get("deps"), c.get("user"), input));
  });
