import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import pkg from "../../package.json" with { type: "json" };
import { createAuthenticator } from "../auth";
import { openDatabase, type Database } from "../db";
import { backendEnv, type BackendEnv } from "../env";
import { accountRoutes, devRoutes, loadSessionUser } from "../modules/accounts";
import { creditRoutes, cronRoutes } from "../modules/credit";
import {
  adminRoutes,
  keywordModerator,
  reportRoutes,
  type ContentModerator,
} from "../modules/moderation";
import { promptRoutes, skillRoutes } from "../modules/prompts";
import {
  commentRoutes,
  leaderboardRoutes,
  notificationRoutes,
  promptSocialRoutes,
  userRoutes,
} from "../modules/social";
import { uploadRoutes } from "../modules/uploads";
import { createStorage, type Storage } from "../storage";
import { clientIp } from "./helpers";
import { memoryRateLimiter, upstashRateLimiter, type RateLimiter } from "./rate-limit";
import { turnstileVerifier, type TurnstileVerifier } from "./turnstile";
import { ApiError, apiError, type AppDeps, type AppEnv } from "./types";

export interface ApiOptions {
  env?: BackendEnv;
  /** An open database (tests pass a fresh PGlite); otherwise opened from DATABASE_URL. */
  database?: Database | Promise<Database>;
  now?: () => Date;
  storage?: Storage;
  rateLimiter?: RateLimiter;
  turnstile?: TurnstileVerifier;
  moderator?: ContentModerator;
}

/**
 * The whole HTTP API under /api. Deployed on Vercel from src/index.ts, run locally by
 * src/standalone.ts, and tested with app.request(). Frontends reach it through their /api rewrite.
 */
export function createApi(options: ApiOptions = {}) {
  const env = options.env ?? backendEnv();
  const now = options.now ?? (() => new Date());
  let ready: Promise<AppDeps> | undefined;
  const deps = () =>
    (ready ??= (async () => {
      const database = await (options.database ?? openDatabase(env, now));
      return {
        env,
        database,
        db: database.db,
        now,
        storage: options.storage ?? createStorage(env),
        auth: createAuthenticator(env),
        rateLimiter:
          options.rateLimiter ??
          (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
            ? upstashRateLimiter(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)
            : memoryRateLimiter()),
        turnstile: options.turnstile ?? turnstileVerifier(env.TURNSTILE_SECRET_KEY),
        moderator: options.moderator ?? keywordModerator(),
      };
    })());

  const app = new Hono<AppEnv>()
    .basePath("/api")
    .use(async (c, next) => {
      const d = await deps();
      c.set("deps", d);
      const identity = await d.auth.identify(c);
      c.set("user", identity ? await loadSessionUser(d, identity) : null);
      c.header("X-Content-Type-Options", "nosniff");
      await next();
    })
    /** Mutations are rate limited per viewer, or per IP when anonymous. */
    .use(async (c, next) => {
      const method = c.req.method;
      if (
        method !== "GET" &&
        method !== "HEAD" &&
        method !== "OPTIONS" &&
        !c.req.path.startsWith("/api/internal/")
      ) {
        const d = c.get("deps");
        const who = c.get("user")?.id ?? `ip:${clientIp(c)}`;
        const r = await d.rateLimiter.hit(`mut:${who}`, d.env.RATE_LIMIT_PER_MINUTE, 60_000);
        if (!r.ok)
          throw new ApiError(429, "RATE_LIMITED", "Too many requests, slow down", undefined, {
            "Retry-After": String(r.retryAfterS),
          });
      }
      await next();
    })
    .get("/health", async (c) => {
      const d = c.get("deps");
      c.header("Cache-Control", "no-store");
      return c.json({
        ok: true,
        db: d.database.kind,
        auth: d.auth.mode,
        storage: d.storage.kind,
        version: pkg.version,
      });
    })
    .route("/me", accountRoutes)
    .route("/dev", devRoutes)
    .route("/prompts", promptRoutes)
    .route("/prompts", promptSocialRoutes)
    .route("/prompts", reportRoutes)
    .route("/comments", commentRoutes)
    .route("/skills", skillRoutes)
    .route("/users", userRoutes)
    .route("/leaderboard", leaderboardRoutes)
    .route("/notifications", notificationRoutes)
    .route("/credit", creditRoutes)
    .route("/uploads", uploadRoutes)
    .route("/admin", adminRoutes)
    .route("/internal/cron", cronRoutes)
    .notFound((c) => apiError(c, 404, "NOT_FOUND", "No such endpoint"))
    .onError((err, c) => {
      if (err instanceof ApiError) {
        for (const [k, v] of Object.entries(err.headers ?? {})) c.header(k, v);
        return apiError(c, err.status, err.code, err.message, err.details);
      }
      if (err instanceof HTTPException) {
        const status = err.status;
        const code =
          status === 413 ? "PAYLOAD_TOO_LARGE" : status === 401 ? "UNAUTHENTICATED" : "BAD_REQUEST";
        return apiError(c, status === 413 || status === 401 ? status : 400, code, err.message);
      }
      console.error(err);
      return apiError(c, 500, "INTERNAL", "Something went wrong");
    });
  return Object.assign(app, { ready: deps });
}

export type Api = ReturnType<typeof createApi>;
