import { z } from "zod";

/**
 * Backend environment, validated once. Secrets are read here and nowhere else
 * (ESLint blocks process.env.<SECRET> in every other file).
 */
const DEV_SECRET = "montakun-dev-only-secret-do-not-use-in-production";

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));
const flag = z
  .string()
  .optional()
  .transform((v) => v === "1" || v === "true");

const schema = z
  .object({
    NODE_ENV: z.string().default("development"),
    /** Set by Vercel on every deployment (production | preview | development). */
    VERCEL_ENV: optionalString,
    /** Set to "1" by Vercel. */
    VERCEL: optionalString,
    /** Set to "true" by Render on every instance. */
    RENDER: optionalString,
    /** Set by Fly.io on every Machine: the app name. */
    FLY_APP_NAME: optionalString,
    /**
     * Trust X-Forwarded-For / X-Real-IP for the client IP (rate limits, Turnstile).
     * Default: on behind Vercel or Fly.io, off otherwise (the socket address is used).
     * On Fly.io the client IP comes from Fly-Client-IP, which Fly Proxy sets.
     */
    TRUST_PROXY: z.enum(["0", "1", "true", "false"]).optional(),
    /** Unset → PGlite in process (migrations + seed at start). Set → real Postgres. */
    DATABASE_URL: optionalString,
    /** PGlite only: keep the database in this folder between restarts (default: in memory). */
    PGLITE_DATA_DIR: optionalString,
    /** Postgres only: apply supabase/bootstrap.sql + migrations at start. */
    DB_MIGRATE: flag,
    /** Postgres only: insert the seed at start if it is missing. Refused in production (seedBlockedReason). */
    SEED: flag,
    /** Allow the demo seed on a Supabase-hosted database (a throwaway staging project only). */
    ALLOW_DEMO_SEED: flag,
    /** dev (default unless NODE_ENV=production) | supabase */
    AUTH_MODE: z.enum(["dev", "supabase"]).optional(),
    ALLOW_DEV_AUTH: flag,
    /** Signs the dev session cookie. Any string works locally. */
    SESSION_SECRET: optionalString,
    NEXT_PUBLIC_SUPABASE_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: optionalString,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    /** HS256 secret of the Supabase project; without it the backend uses the project JWKS. */
    SUPABASE_JWT_SECRET: optionalString,
    /** Video provider of new jobs when provider_config has no enabled default row. */
    DEFAULT_PROVIDER: z.enum(["mock", "fal", "veo", "grok", "colabWan"]).default("mock"),
    /** fal.ai key for the paid video providers (fal = Wan 2.2, veo = Veo 3.1 Lite). */
    FAL_KEY: optionalString,
    /**
     * Public address of this backend, for providers that report a finished clip themselves
     * (POST /api/webhooks/:provider). Unset = the editor's polling alone finds out.
     */
    WEBHOOK_BASE_URL: z
      .url()
      .transform((v) => v.replace(/\/+$/, ""))
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** System AI for "Try it" images and prompt verification: mock (default) | cloudflare. */
    AI_PROVIDER: z.enum(["mock", "cloudflare"]).default("mock"),
    /** Cloudflare Workers AI: account id + API token with "Workers AI: Read" (+ Edit). */
    CF_ACCOUNT_ID: optionalString,
    CF_AI_TOKEN: optionalString,
    CF_IMAGE_MODEL: z.string().default("@cf/black-forest-labs/flux-1-schnell"),
    CF_LLM_MODEL: z.string().default("@cf/google/gemma-4-26b-a4b-it"),
    /** Own chat model (OpenAI-compatible, base URL ending in /v1) for Try-it; Workers AI is the fallback. */
    CHAT_URL: optionalString,
    CHAT_API_KEY: optionalString,
    CHAT_MODEL: z.string().default("montakun-chat-4b"),
    /** How long to wait for the own model before falling back (CPU answers take 20-60 s). */
    CHAT_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(110_000).default(75_000),
    /** Embedding model of the assistant's semantic search (Workers AI). */
    CF_EMBED_MODEL: z.string().default("@cf/google/embeddinggemma-300m"),
    /** Site-wide cap of AI answers from the assistant per day (protects the free Neurons). */
    ASK_DAILY_ANSWERS: z.coerce.number().int().positive().default(400),
    /**
     * NSFW check of uploaded images at publish time with Montakun's own ONNX classifier
     * (models/moderation.int8.onnx). auto (default): on when deployed. A flagged prompt waits
     * in the review queue.
     */
    MEDIA_SCAN: z.enum(["auto", "off", "onnx"]).default("auto"),
    /** Folder with moderation.int8.onnx + moderation.meta.json. */
    MEDIA_SCAN_MODEL_DIR: z.string().default("models"),
    /** Summed probability of the sensitive classes at which an image is flagged (default: model's own, 0.5). */
    MEDIA_SCAN_THRESHOLD: z.coerce.number().min(0).max(1).optional(),
    /** A video without a poster frame cannot be scanned: review (default) or allow. */
    MEDIA_SCAN_VIDEO: z.enum(["review", "allow"]).default("review"),
    /** Try-it runs per 24 h for all users together (keeps us inside the free allowance). */
    TRY_RUN_DAILY_LIMIT: z.coerce.number().int().positive().default(150),
    /** Try-it chat messages per 24 h for all users together (Workers AI free allowance). */
    TRY_CHAT_DAILY_MESSAGES: z.coerce.number().int().positive().default(300),
    CRON_SECRET: z
      .string()
      .min(16)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** Bearer token of the data pipeline (POST /api/internal/import/*). Unset = import is off when deployed. */
    IMPORT_TOKEN: z
      .string()
      .min(24)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** Handle of the account imported prompts are posted under (created on first import). */
    IMPORT_AUTHOR_HANDLE: z
      .string()
      .regex(/^[a-z0-9_]{3,30}$/)
      .default("montakun_curator"),
    /**
     * Run the system LLM check when a user publishes (or edits a live) prompt; "invalid" goes to
     * the review queue with the reasons. auto (default): on when AI_PROVIDER=cloudflare.
     */
    PUBLISH_VERIFY: z.enum(["auto", "0", "1"]).default("auto"),
    /** Run the system LLM check on every imported prompt; "invalid" goes to the review queue. */
    IMPORT_VERIFY: z
      .enum(["0", "1"])
      .default("1")
      .transform((v) => v === "1"),
    /** Sites whose pages may call this API from the browser (CORS), comma separated origins. */
    CORS_ORIGINS: z
      .string()
      .default("https://montakun.com,https://www.montakun.com")
      .transform((v) => v.split(",").flatMap((o) => o.trim().replace(/\/+$/, "") || [])),
    /** Public address of the website, for links in e-mails to the owner. */
    SITE_URL: z
      .url()
      .default("https://montakun.com")
      .transform((v) => v.replace(/\/+$/, "")),
    /** Where feedback is e-mailed: a verified destination address on Cloudflare. Unset = no mail. */
    FEEDBACK_EMAIL_TO: optionalString,
    /** Sender address, on a domain set up for Cloudflare Email. */
    FEEDBACK_EMAIL_FROM: z.string().default("alerts@montakun.com"),
    /** Cloudflare API token that may send e-mail; CF_AI_TOKEN is used when unset. */
    CF_EMAIL_TOKEN: optionalString,
    TURNSTILE_SECRET_KEY: optionalString,
    /**
     * Shared with the website (same name there). Set: only the website may call this API, except
     * /api/health and /api/internal/*. Set it on the website first (src/http/edge.ts).
     */
    EDGE_SECRET: z
      .string()
      .min(32)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    UPSTASH_REDIS_REST_URL: optionalString,
    UPSTASH_REDIS_REST_TOKEN: optionalString,
    /** Mutations per viewer (or IP) per minute. */
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
    /** All requests per visitor address per minute, reads included (needs EDGE_SECRET). */
    IP_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
    /** Requests worked on at the same time; more get 503 at once instead of slowing everybody. */
    MAX_IN_FLIGHT: z.coerce.number().int().positive().default(150),
    R2_ACCOUNT_ID: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET: optionalString,
    R2_PUBLIC_BASE_URL: optionalString,
    /** Local upload storage when R2 is not set. */
    UPLOAD_DIR: z.string().default("./.uploads"),
    /** HMAC key for local upload URLs; defaults to SESSION_SECRET or a dev value. */
    UPLOAD_SIGNING_SECRET: optionalString,
  })
  .transform((env) => {
    /** Deployed: NODE_ENV=production, or any Vercel deployment (preview URLs are public too). */
    const deployed =
      env.NODE_ENV === "production" ||
      env.VERCEL_ENV === "production" ||
      env.VERCEL_ENV === "preview";
    return {
      ...env,
      deployed,
      onFly: !!env.FLY_APP_NAME,
      /** Where this process runs; /api/health reports it so failover can be checked. */
      host: env.FLY_APP_NAME
        ? ("fly" as const)
        : env.RENDER
          ? ("render" as const)
          : ("local" as const),
      publishVerify:
        env.PUBLISH_VERIFY === "1" ||
        (env.PUBLISH_VERIFY === "auto" && env.AI_PROVIDER === "cloudflare"),
      trustProxy: env.TRUST_PROXY
        ? env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true"
        : !!env.VERCEL || !!env.FLY_APP_NAME,
      AUTH_MODE: env.AUTH_MODE ?? (deployed ? "supabase" : "dev"),
    };
  })
  .superRefine((env, ctx) => {
    const prod = env.deployed;
    if (env.AUTH_MODE === "dev" && prod && !env.ALLOW_DEV_AUTH)
      ctx.addIssue({
        code: "custom",
        message:
          "AUTH_MODE=dev is refused when NODE_ENV=production or on Vercel (set ALLOW_DEV_AUTH=1 for demos)",
      });
    if (env.AI_PROVIDER === "cloudflare" && (!env.CF_ACCOUNT_ID || !env.CF_AI_TOKEN))
      ctx.addIssue({
        code: "custom",
        message: "AI_PROVIDER=cloudflare needs CF_ACCOUNT_ID and CF_AI_TOKEN",
      });
    const seedBlocked = env.SEED ? seedBlockedReason(env) : null;
    if (seedBlocked) ctx.addIssue({ code: "custom", message: seedBlocked });
    if (env.AUTH_MODE === "supabase" && !env.SUPABASE_JWT_SECRET && !env.NEXT_PUBLIC_SUPABASE_URL)
      ctx.addIssue({
        code: "custom",
        message: "AUTH_MODE=supabase needs SUPABASE_JWT_SECRET or NEXT_PUBLIC_SUPABASE_URL (JWKS)",
      });
    // Deployed, every HMAC key must be a real secret: never the built-in dev value.
    const weak = (v: string | undefined) => !v || v.length < 32 || v === DEV_SECRET;
    if (prod && env.AUTH_MODE === "dev" && weak(env.SESSION_SECRET))
      ctx.addIssue({
        code: "custom",
        message: "Set SESSION_SECRET (at least 32 characters) in production",
      });
    const localUploads = !r2Config(env);
    if (prod && localUploads && weak(env.UPLOAD_SIGNING_SECRET ?? env.SESSION_SECRET))
      ctx.addIssue({
        code: "custom",
        message:
          "Local uploads in production need UPLOAD_SIGNING_SECRET or SESSION_SECRET (at least 32 characters)",
      });
  });

export type BackendEnv = z.infer<typeof schema>;

let cached: BackendEnv | undefined;
export function backendEnv(source: Record<string, string | undefined> = process.env): BackendEnv {
  if (source !== process.env) return schema.parse(source);
  cached ??= schema.parse(process.env);
  return cached;
}

/**
 * Why the demo seed (test accounts @montakun.test, sample prompts, Credit rows) must not be written,
 * or null when it may. Production data starts clean: the seed is for local, test, CI and the Docker
 * demo only, and the Credit ledger refuses DELETE, so a seeded database cannot be cleaned later.
 */
export function seedBlockedReason(env: {
  deployed: boolean;
  ALLOW_DEV_AUTH: boolean;
  ALLOW_DEMO_SEED: boolean;
  DATABASE_URL?: string;
}): string | null {
  if (env.deployed && !env.ALLOW_DEV_AUTH)
    return "SEED is refused in production: the seed holds test accounts and demo data (the Docker demo sets ALLOW_DEV_AUTH=1)";
  if (env.DATABASE_URL && !env.ALLOW_DEMO_SEED && isSupabaseHost(env.DATABASE_URL))
    return "Refusing to seed a Supabase-hosted database; set ALLOW_DEMO_SEED=1 only for a throwaway staging project";
  return null;
}

function isSupabaseHost(databaseUrl: string): boolean {
  try {
    return /(^|\.)supabase\.(co|com)$/i.test(new URL(databaseUrl).hostname);
  } catch {
    return false;
  }
}

export const sessionSecret = (env: BackendEnv) => env.SESSION_SECRET ?? DEV_SECRET;
export const uploadSecret = (env: BackendEnv) =>
  env.UPLOAD_SIGNING_SECRET ?? env.SESSION_SECRET ?? DEV_SECRET;

/** R2 settings, or null when R2 is not set up (local disk storage). */
export function r2Config(
  env: Pick<
    BackendEnv,
    | "R2_ACCOUNT_ID"
    | "R2_ACCESS_KEY_ID"
    | "R2_SECRET_ACCESS_KEY"
    | "R2_BUCKET"
    | "R2_PUBLIC_BASE_URL"
  >,
) {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) return null;
  return {
    accountId: R2_ACCOUNT_ID,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET,
    publicBaseUrl: env.R2_PUBLIC_BASE_URL ?? "",
  };
}
