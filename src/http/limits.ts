import { clientIp } from "./helpers";
import { ApiError, type AppDeps, type Ctx, type SessionUser } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How often one account (or one address, for guests) may do something, on top of the general
 * RATE_LIMIT_PER_MINUTE. Far above what a person does, far below what a script wants.
 */
export const ACTION_LIMITS = {
  comment: [
    [6, MINUTE],
    [100, DAY],
  ],
  /** Every follow notifies somebody. */
  follow: [[60, HOUR]],
  report: [[20, HOUR]],
  /** "Still works" / "outdated" reports. */
  trial: [[30, HOUR]],
  /** Every message may reach the owner's inbox. */
  feedback: [
    [5, HOUR],
    [15, DAY],
  ],
  /** New posts, drafts included. */
  create: [[60, HOUR]],
  skill: [[20, DAY]],
  /** Blog posts, edits included: each one is read by the system LLM. */
  article: [
    [10, HOUR],
    [20, DAY],
  ],
  upload: [[300, DAY]],
  /** Each one runs the system LLM. */
  llm: [[40, HOUR]],
  ask: [
    [10, MINUTE],
    [100, DAY],
  ],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;
export type LimitedAction = keyof typeof ACTION_LIMITS;

export async function limitAction(deps: AppDeps, who: string, action: LimitedAction) {
  for (const [limit, windowMs] of ACTION_LIMITS[action]) {
    const r = await deps.rateLimiter.hit(`${action}:${windowMs}:${who}`, limit, windowMs);
    if (!r.ok)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Too many requests, slow down",
        { reason: "action_limit", action },
        { "Retry-After": String(r.retryAfterS) },
      );
  }
}

/** The same for a request handler: the signed-in account, else the visitor's address. */
export const limitRequest = (c: Ctx, action: LimitedAction, user: SessionUser | null) =>
  limitAction(c.get("deps"), user?.id ?? `ip:${clientIp(c)}`, action);
