import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import pkg from "../../package.json" with { type: "json" };
import { createAuthenticator } from "../auth";
import { openDatabase, type Database } from "../db";
import { backendEnv, type BackendEnv } from "../env";
import { accountRoutes, devRoutes, loadSessionUser } from "../modules/accounts";
import { adminArticleRoutes, articleAddresses, articleRoutes } from "../modules/articles";
import { askRoutes } from "../modules/ask";
import { creditRoutes, cronRoutes } from "../modules/credit";
import { adminFeedbackRoutes, feedbackRoutes } from "../modules/feedback";
import { importRoutes } from "../modules/imports";
import {
  adminRoutes,
  keywordModerator,
  commentReportRoutes,
  reportRoutes,
  nsfwScanner,
  onnxClassifier,
  type ContentModerator,
  type MediaScanner,
  type NsfwModelMeta,
  type ScannedMedia,
} from "../modules/moderation";
import { promptAddresses, promptRoutes, skillAddresses, skillRoutes } from "../modules/prompts";
import {
  createSystemAi,
  promptTryRoutes,
  tryChatRoutes,
  tryRunRoutes,
  type SystemAi,
} from "../modules/tryrun";
import {
  createVideoProviders,
  providerFactories,
  generateRoutes,
  jobRoutes,
  sampleRoutes,
  webhookRoutes,
  type ProviderFactories,
} from "../modules/video";
import {
  commentRoutes,
  leaderboardRoutes,
  notificationRoutes,
  promptSocialRoutes,
  userRoutes,
} from "../modules/social";
import { promptTrialRoutes } from "../modules/trials";
import { assetRoutes } from "../modules/assets";
import { uploadRoutes } from "../modules/uploads";
import { createStorage, type Storage } from "../storage";
import { blockedAtEdge, edgeClientIp, ipBucket } from "./edge";
import { cacheFor, clientIp } from "./helpers";
import { errorWindow } from "./error-window";
import { describeError } from "./log";
import { adminMailer, type AdminMailer } from "./mailer";
import { memoryRateLimiter, upstashRateLimiter, type RateLimiter } from "./rate-limit";
import { turnstileVerifier, type TurnstileVerifier } from "./turnstile";
import { ApiError, apiError, type AppDeps, type AppEnv } from "./types";

/** Largest JSON request body accepted (file bytes use the signed upload route). */
export const JSON_BODY_MAX_BYTES = 1024 * 1024;
/** A try-it chat message carries its pictures inline (12 × ≤ 1.5 MB as base64, at most). */
export const TRY_CHAT_BODY_MAX_BYTES = 8 * 1024 * 1024;
const TRY_CHAT_MESSAGE_PATH = /^\/api\/try-chats\/[^/]+\/messages$/;

/** invalid_text_representation, invalid_datetime_format, datetime_field_overflow, numeric_value_out_of_range. */
const BAD_INPUT_SQLSTATES = new Set(["22P02", "22007", "22008", "22003"]);
/** SQLSTATE of a Postgres error, also when Drizzle wraps it (postgres-js and PGlite). */
function sqlState(err: unknown): string | undefined {
  for (
    let e = err, i = 0;
    e && typeof e === "object" && i < 3;
    e = (e as { cause?: unknown }).cause, i++
  ) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/**
 * The NSFW scan of uploaded images with Montakun's ONNX classifier (MEDIA_SCAN; auto = on when
 * deployed and the model file is there). Files are read back from local storage or the public R2 URL.
 */
/** The NSFW model when media scanning is on (one ONNX session shared by every caller). */
function nsfwModel(env: BackendEnv) {
  if (env.MEDIA_SCAN === "off" || (env.MEDIA_SCAN === "auto" && !env.deployed)) return null;
  const dir = resolve(env.MEDIA_SCAN_MODEL_DIR);
  const modelPath = join(dir, "moderation.int8.onnx");
  const metaPath = join(dir, "moderation.meta.json");
  if (!existsSync(modelPath) || !existsSync(metaPath)) {
    if (env.MEDIA_SCAN === "onnx") throw new Error(`MEDIA_SCAN=onnx: no model in ${dir}`);
    console.warn("media scan off: model files not found (MEDIA_SCAN_MODEL_DIR)");
    return null;
  }
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as NsfwModelMeta;
  return { meta, classify: onnxClassifier(modelPath, meta) };
}
const nsfwModels = new WeakMap<BackendEnv, ReturnType<typeof nsfwModel>>();
const nsfwModelOf = (env: BackendEnv) => {
  if (!nsfwModels.has(env)) nsfwModels.set(env, nsfwModel(env));
  return nsfwModels.get(env)!;
};

/**
 * Loads the NSFW model before the server takes traffic. On a small CPU the first scan otherwise
 * blocks every request for several seconds. A failure here is not fatal: the next scan retries.
 */
export async function warmModels(env: BackendEnv): Promise<void> {
  const model = nsfwModelOf(env);
  if (!model) return;
  try {
    const { default: sharp } = await import("sharp");
    const blank = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    await model.classify(new Uint8Array(blank));
  } catch (err) {
    console.warn("NSFW model warm-up failed", err instanceof Error ? err.message : err);
  }
}

/** Checks picture bytes with the NSFW model; fails closed. Off locally (like media scans). */
export function imageChecker(env: BackendEnv) {
  const model = nsfwModelOf(env);
  if (!model) return async () => [] as string[];
  const scanner = nsfwScanner({
    classify: model.classify,
    classes: model.meta.classes,
    read: async (key) => pending.get(key) ?? null,
    threshold: env.MEDIA_SCAN_THRESHOLD ?? model.meta.sensitive_threshold,
    videoWithoutPoster: "review",
  });
  const pending = new Map<string, Uint8Array>();
  let n = 0;
  return async (bytes: Uint8Array) => {
    const key = `inline:${++n}`;
    pending.set(key, bytes);
    try {
      return await scanner.scan({ key, mime: "image/jpeg" } as ScannedMedia);
    } finally {
      pending.delete(key);
    }
  };
}

export function mediaScanners(env: BackendEnv, storage: Storage): MediaScanner[] {
  const model = nsfwModelOf(env);
  if (!model) return [];
  const { meta } = model;
  const read = async (key: string) => {
    if (storage.local && !/^https?:\/\//.test(key)) return storage.local.read(key);
    const res = await fetch(storage.publicUrl(key), { signal: AbortSignal.timeout(20_000) });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  };
  return [
    nsfwScanner({
      classify: model.classify,
      classes: meta.classes,
      read,
      threshold: env.MEDIA_SCAN_THRESHOLD ?? meta.sensitive_threshold,
      videoWithoutPoster: env.MEDIA_SCAN_VIDEO,
    }),
  ];
}

/** Does the database answer within 5 seconds? */
async function databaseAnswers(d: AppDeps): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      d.db.execute(sql`select 1`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 5_000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface ApiOptions {
  env?: BackendEnv;
  /** An open database (tests pass a fresh PGlite); otherwise opened from DATABASE_URL. */
  database?: Database | Promise<Database>;
  now?: () => Date;
  storage?: Storage;
  rateLimiter?: RateLimiter;
  turnstile?: TurnstileVerifier;
  moderator?: ContentModerator;
  imageCheck?: (bytes: Uint8Array) => Promise<string[]>;
  ai?: SystemAi;
  videoFactories?: ProviderFactories;
  mailer?: AdminMailer;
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
      const storage = options.storage ?? createStorage(env);
      return {
        env,
        database,
        db: database.db,
        now,
        storage,
        auth: createAuthenticator(env),
        rateLimiter:
          options.rateLimiter ??
          (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
            ? upstashRateLimiter(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)
            : memoryRateLimiter()),
        turnstile: options.turnstile ?? turnstileVerifier(env.TURNSTILE_SECRET_KEY),
        moderator: options.moderator ?? keywordModerator(mediaScanners(env, storage)),
        imageCheck: options.imageCheck ?? imageChecker(env),
        ai: options.ai ?? createSystemAi(env),
        videoProviders: createVideoProviders({
          db: database.db,
          defaultProvider: env.DEFAULT_PROVIDER,
          factories: options.videoFactories ?? providerFactories(env),
        }),
        mailer: options.mailer ?? adminMailer(env),
      };
    })());

  /** Unexpected errors of the last 10 minutes; the uptime monitor reads the count in /health. */
  const errors = errorWindow(10 * 60_000, () => now().getTime());
  const startedAt = new Date().toISOString();
  let inFlight = 0;

  /** JSON bodies are small; file bytes only go through the signed local upload route. */
  const jsonBodyLimit = bodyLimit({
    maxSize: JSON_BODY_MAX_BYTES,
    onError: (c) => apiError(c, 413, "PAYLOAD_TOO_LARGE", "Request body is too large"),
  });

  const chatBodyLimit = bodyLimit({
    maxSize: TRY_CHAT_BODY_MAX_BYTES,
    onError: (c) => apiError(c, 413, "PAYLOAD_TOO_LARGE", "Request body is too large"),
  });

  const app = new Hono<AppEnv>()
    .basePath("/api")
    // The site calls /api on its own origin (src/proxy.ts there), so this only matters for pages
    // on montakun.com that call the backend host directly. No cookies cross origins.
    .use(
      cors({
        origin: env.CORS_ORIGINS,
        allowMethods: ["GET", "POST", "PATCH", "DELETE"],
        allowHeaders: ["Content-Type", "Authorization"],
        maxAge: 86_400,
      }),
    )
    /** Cheap refusals first, before the body is read or the database is asked anything. */
    .use(async (c, next) => {
      if (blockedAtEdge(c, env))
        return apiError(c, 403, "FORBIDDEN", "Use https://montakun.com to reach this API");
      const health = c.req.path === "/api/health";
      if (!health && inFlight >= env.MAX_IN_FLIGHT) {
        c.header("Retry-After", "5");
        return apiError(c, 503, "OVERLOADED", "Too busy right now, try again in a moment");
      }
      inFlight++;
      try {
        const ip = edgeClientIp(c, env);
        if (ip) {
          const { rateLimiter } = await deps();
          const r = await rateLimiter.hit(`ip:${ipBucket(ip)}`, env.IP_LIMIT_PER_MINUTE, 60_000);
          if (!r.ok) {
            c.header("Retry-After", String(r.retryAfterS));
            return apiError(c, 429, "RATE_LIMITED", "Too many requests, slow down");
          }
        }
        await next();
      } finally {
        inFlight--;
      }
    })
    .use((c, next) =>
      c.req.path.startsWith("/api/uploads/local/")
        ? next()
        : TRY_CHAT_MESSAGE_PATH.test(c.req.path)
          ? chatBodyLimit(c, next)
          : jsonBodyLimit(c, next),
    )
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
      // ?deep=1 also asks the database, for the uptime monitor. The plain check stays cheap: a
      // slow database must not make the host restart a healthy process.
      const deep = c.req.query("deep") === "1";
      const dbOk = deep ? await databaseAnswers(d) : undefined;
      const body = {
        ok: dbOk !== false,
        host: d.env.host,
        startedAt,
        errors10m: errors.count(),
        ...(deep ? { dbOk } : {}),
        db: d.database.kind,
        auth: d.auth.mode,
        storage: d.storage.kind,
        version: pkg.version,
      };
      return c.json(body, body.ok ? 200 : 503);
    })
    /** Addresses of everything public, for the website's sitemap.xml. */
    .get("/sitemap", async (c) => {
      const { db } = c.get("deps");
      const [prompts, skills, articles] = await Promise.all([
        promptAddresses(db),
        skillAddresses(db),
        articleAddresses(db),
      ]);
      cacheFor(c, 3600);
      return c.json({ prompts, skills, articles });
    })
    .route("/me", accountRoutes)
    .route("/dev", devRoutes)
    .route("/prompts", promptRoutes)
    .route("/prompts", promptSocialRoutes)
    .route("/prompts", reportRoutes)
    .route("/prompts", promptTryRoutes)
    .route("/prompts", promptTrialRoutes)
    .route("/try-runs", tryRunRoutes)
    .route("/try-chats", tryChatRoutes)
    .route("/comments", commentRoutes)
    .route("/comments", commentReportRoutes)
    .route("/skills", skillRoutes)
    .route("/ask", askRoutes)
    .route("/users", userRoutes)
    .route("/leaderboard", leaderboardRoutes)
    .route("/notifications", notificationRoutes)
    .route("/credit", creditRoutes)
    .route("/uploads", uploadRoutes)
    .route("/assets", assetRoutes)
    .route("/samples", sampleRoutes)
    .route("/generate", generateRoutes)
    .route("/jobs", jobRoutes)
    .route("/webhooks", webhookRoutes)
    .route("/articles", articleRoutes)
    .route("/admin/articles", adminArticleRoutes)
    .route("/feedback", feedbackRoutes)
    .route("/admin/feedback", adminFeedbackRoutes)
    .route("/admin", adminRoutes)
    .route("/internal/cron", cronRoutes)
    .route("/internal/import", importRoutes)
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
      // A client value Postgres could not cast (e.g. a forged cursor): the caller's fault, not a 500.
      if (BAD_INPUT_SQLSTATES.has(sqlState(err) ?? ""))
        return apiError(c, 400, "BAD_REQUEST", "Invalid parameter");
      errors.add();
      console.error("Unhandled error", describeError(err));
      return apiError(c, 500, "INTERNAL", "Something went wrong");
    });
  return Object.assign(app, { ready: deps });
}

export type Api = ReturnType<typeof createApi>;
