import { Hono } from "hono";
import { backendEnv, supabaseConfig, type BackendEnv } from "../env";
import { accountRoutes } from "../modules/accounts";
import { promptRoutes } from "../modules/prompts";
import { createServices } from "../services";
import { supabaseFromRequest } from "./supabase";
import { apiError, type AppEnv } from "./types";

/**
 * The whole HTTP API under /api. Deployed on Vercel from src/index.ts, run locally by
 * src/standalone.ts, and tested with app.request(). Frontends reach it through their /api rewrite.
 */
export function createApi(env: BackendEnv = backendEnv()) {
  const supabase = supabaseConfig(env);
  return new Hono<AppEnv>()
    .basePath("/api")
    .use(async (c, next) => {
      c.set(
        "services",
        createServices({ env, supabase: supabase ? supabaseFromRequest(c, supabase) : null }),
      );
      await next();
    })
    .get("/health", (c) => c.json({ ok: true, dataSource: env.DATA_SOURCE }))
    .route("/me", accountRoutes)
    .route("/prompts", promptRoutes)
    .notFound((c) => apiError(c, 404, "NOT_FOUND", "No such endpoint"))
    .onError((err, c) => {
      console.error(err);
      return apiError(c, 500, "INTERNAL", "Something went wrong");
    });
}

export type Api = ReturnType<typeof createApi>;
