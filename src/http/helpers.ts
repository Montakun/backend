import { getConnInfo } from "@hono/node-server/conninfo";
import { z } from "zod";
import { edgeClientIp, ipBucket } from "./edge";
import { ApiError, type Ctx, type SessionUser } from "./types";

/** 401 when anonymous, 403 when banned. */
export function requireUser(c: Ctx): SessionUser {
  const user = c.get("user");
  if (!user) throw new ApiError(401, "UNAUTHENTICATED", "Sign in first");
  if (user.status !== "active") throw new ApiError(403, "FORBIDDEN", "This account is not active");
  return user;
}

export function requireAdmin(c: Ctx): SessionUser {
  const user = requireUser(c);
  if (user.role !== "admin") throw new ApiError(403, "FORBIDDEN", "Admins only");
  return user;
}

function invalid(error: z.ZodError, what: string): never {
  throw new ApiError(400, "BAD_REQUEST", `Invalid ${what}`, z.flattenError(error));
}

export async function body<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.infer<T>> {
  let raw: unknown = {};
  const text = await c.req.text();
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ApiError(400, "BAD_REQUEST", "Body must be JSON");
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) invalid(parsed.error, "body");
  return parsed.data;
}

/** Reads the query string; the keys in `lists` may repeat (?model=a&model=b) and become arrays. */
export function query<T extends z.ZodType>(c: Ctx, schema: T, lists: string[] = []): z.infer<T> {
  const many = Object.fromEntries(lists.map((k) => [k, c.req.queries(k)]));
  const parsed = schema.safeParse({ ...c.req.query(), ...many });
  if (!parsed.success) invalid(parsed.error, "query");
  return parsed.data;
}

export const uuidParam = (c: Ctx, name = "id"): string => {
  const v = c.req.param(name);
  if (!v || !z.uuid().safeParse(v).success) throw new ApiError(404, "NOT_FOUND", "Not found");
  return v;
};

/**
 * Cache-Control: anonymous GETs may be cached by the CDN; anything seen with a viewer is
 * private and never stored (Credit and liked/saved flags are per person).
 */
export function cacheFor(c: Ctx, publicSeconds = 30) {
  c.header("Vary", "Cookie, Authorization");
  c.header(
    "Cache-Control",
    c.get("user")
      ? "private, no-store"
      : `public, s-maxage=${publicSeconds}, stale-while-revalidate=${publicSeconds * 2}`,
  );
}
export const noStore = (c: Ctx) => c.header("Cache-Control", "private, no-store");

// ---------- cursor pagination ----------
export const pageQuery = {
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
};

export type CursorValue = string | number;
export const encodeCursor = (values: CursorValue[]) =>
  Buffer.from(JSON.stringify(values)).toString("base64url");
export function decodeCursor(cursor: string | undefined, arity: number): CursorValue[] | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString()) as unknown;
    if (
      Array.isArray(v) &&
      v.length === arity &&
      v.every((x) => typeof x === "string" || typeof x === "number")
    )
      return v as CursorValue[];
  } catch {
    // fall through
  }
  throw new ApiError(400, "BAD_REQUEST", "Invalid cursor");
}

/** Takes limit+1 rows and turns them into { items, nextCursor }. */
export function toPage<R, T>(
  rows: R[],
  limit: number,
  cursorOf: (r: R) => CursorValue[],
  map: (rows: R[]) => T[] | Promise<T[]>,
): Promise<{ items: T[]; nextCursor: string | null }> | { items: T[]; nextCursor: string | null } {
  const more = rows.length > limit;
  const slice = more ? rows.slice(0, limit) : rows;
  const nextCursor = more ? encodeCursor(cursorOf(slice[slice.length - 1]!)) : null;
  const items = map(slice);
  return items instanceof Promise
    ? items.then((i) => ({ items: i, nextCursor }))
    : { items, nextCursor };
}

/**
 * Client IP for rate limiting anonymous callers. Proxy headers are trusted only when
 * TRUST_PROXY is on (default on Vercel and Fly.io); otherwise anyone could forge a fresh
 * bucket per request, so we use the socket address. On Fly.io only Fly-Client-IP is read:
 * Fly Proxy appends to X-Forwarded-For, so its first hop is whatever the client sent.
 * A call from the website with EDGE_SECRET names the visitor itself, on every host.
 */
export function clientIp(c: Ctx): string {
  return ipBucket(rawClientIp(c));
}

function rawClientIp(c: Ctx): string {
  const env = c.get("deps").env;
  const visitor = edgeClientIp(c, env);
  if (visitor) return visitor;
  if (env.trustProxy && env.onFly) {
    const fly = c.req.header("fly-client-ip")?.trim();
    if (fly) return fly;
  } else if (env.trustProxy) {
    const forwarded =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip")?.trim();
    if (forwarded) return forwarded;
  }
  try {
    return getConnInfo(c).remote.address ?? "local";
  } catch {
    return "local"; // not served by @hono/node-server (e.g. app.request in tests)
  }
}

/** Turnstile (only when TURNSTILE_SECRET_KEY is set): 403 without a valid token. */
export async function requireTurnstile(c: Ctx, token: string | undefined) {
  const t = c.get("deps").turnstile;
  if (!t.enabled) return;
  if (!(await t.verify(token, clientIp(c))))
    throw new ApiError(403, "FORBIDDEN", "Bot check failed, try again", {
      reason: "turnstile",
    });
}
