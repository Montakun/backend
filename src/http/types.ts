import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Database, Db } from "../db";
import type { BackendEnv } from "../env";
import type { Storage } from "../storage";
import type { Authenticator } from "../auth";
import type { AdminMailer } from "./mailer";
import type { RateLimiter } from "./rate-limit";
import type { TurnstileVerifier } from "./turnstile";
import type { ContentModerator } from "../modules/moderation";
import type { SystemAi } from "../modules/tryrun";
import type { VideoProviderRegistry } from "../modules/video";

export type ErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "INSUFFICIENT_CREDIT"
  | "ASK_LIMIT"
  | "TRY_RUN_UNAVAILABLE"
  | "UNSAFE_MEDIA"
  | "CHAT_FULL"
  | "UPSTREAM_FAILED"
  | "PROVIDER_UNAVAILABLE"
  | "QUOTA_EXCEEDED"
  | "BUDGET_EXCEEDED"
  | "OVERLOADED"
  | "INTERNAL";

/** Everything a request may use. Built once per process (or per test). */
export interface AppDeps {
  env: BackendEnv;
  database: Database;
  db: Db;
  now: () => Date;
  storage: Storage;
  auth: Authenticator;
  rateLimiter: RateLimiter;
  turnstile: TurnstileVerifier;
  moderator: ContentModerator;
  /** NSFW check of picture bytes sent straight to a model (try-it chat): flags, [] = fine. */
  imageCheck: (bytes: Uint8Array) => Promise<string[]>;
  /** System models for "Try it" images and prompt verification. */
  ai: SystemAi;
  /** Video models: the default for new jobs, or the one a job was submitted to. */
  videoProviders: VideoProviderRegistry;
  /** E-mail to the site owner (feedback). */
  mailer: AdminMailer;
}

/** The signed-in person as the backend sees them (never sent as is). */
export interface SessionUser {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  role: "user" | "admin";
  status: "active" | "disabled" | "banned" | "deleted";
  locale: string;
  videoNews: boolean;
}

export type AppEnv = { Variables: { deps: AppDeps; user: SessionUser | null } };
export type Ctx = Context<AppEnv>;

/** Thrown anywhere in a handler; rendered as the SRS error shape by app.onError. */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

/** Error shape from SRS "13. API & Tích hợp": { error: { code, message, details? } }. */
export function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: ErrorCode,
  message: string,
  details?: unknown,
) {
  return c.json(
    { error: { code, message, ...(details !== undefined ? { details } : {}) } },
    status,
  );
}
