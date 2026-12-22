import type { Context } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { sessionSecret, type BackendEnv } from "../env";

/**
 * Who is calling (ADR 0003 §3). Two modes:
 * - dev: httpOnly cookie `montakun_dev` (signed user id) set by POST /api/dev/sign-in;
 * - supabase: the Supabase session cookie forwarded by the frontend, or a Bearer token,
 *   verified with SUPABASE_JWT_SECRET (HS256) or the project JWKS.
 */
export interface AuthIdentity {
  userId: string;
  email?: string;
  displayName?: string;
  avatarUrl?: string;
  /** Email confirmed or signed in through an OAuth provider. */
  verified: boolean;
}

export interface Authenticator {
  readonly mode: "dev" | "supabase";
  identify(c: Context): Promise<AuthIdentity | null>;
  /** dev mode only. */
  signIn(c: Context, userId: string): Promise<void>;
  signOut(c: Context): void;
}

export const DEV_COOKIE = "montakun_dev";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAuthenticator(env: BackendEnv): Authenticator {
  const secure = env.deployed;
  const clearSupabaseCookies = (c: Context) => {
    for (const name of Object.keys(getCookie(c)))
      if (/^sb-.+-auth-token(\.\d+)?$/.test(name)) deleteCookie(c, name, { path: "/" });
  };
  if (env.AUTH_MODE === "dev") {
    const secret = sessionSecret(env);
    return {
      mode: "dev",
      async identify(c) {
        const id = await getSignedCookie(c, secret, DEV_COOKIE);
        return typeof id === "string" && UUID.test(id) ? { userId: id, verified: true } : null;
      },
      async signIn(c, userId) {
        await setSignedCookie(c, DEV_COOKIE, userId, secret, {
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
          secure,
          maxAge: 30 * 86_400,
        });
      },
      signOut(c) {
        deleteCookie(c, DEV_COOKIE, { path: "/" });
      },
    };
  }
  const verifyKey = env.SUPABASE_JWT_SECRET
    ? new TextEncoder().encode(env.SUPABASE_JWT_SECRET)
    : createRemoteJWKSet(
        new URL(
          `${env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`,
        ),
      );
  // Supabase signs tokens with iss = <project URL>/auth/v1; a token from another project is refused.
  const issuer = env.NEXT_PUBLIC_SUPABASE_URL
    ? `${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "")}/auth/v1`
    : undefined;
  const checks = { audience: "authenticated", ...(issuer ? { issuer } : {}) };
  return {
    mode: "supabase",
    async identify(c) {
      const token = bearerToken(c) ?? accessTokenFromCookies(getCookie(c));
      if (!token) return null;
      try {
        const { payload } =
          verifyKey instanceof Uint8Array
            ? await jwtVerify(token, verifyKey, { algorithms: ["HS256"], ...checks })
            : await jwtVerify(token, verifyKey, checks);
        return identityFromClaims(payload);
      } catch {
        return null;
      }
    },
    async signIn() {
      throw new Error("Sign-in happens in the browser with Supabase Auth");
    },
    signOut: clearSupabaseCookies,
  };
}

function bearerToken(c: Context): string | null {
  const h = c.req.header("authorization");
  const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
  return m?.[1]?.trim() || null;
}

/**
 * Supabase SSR stores the session in `sb-<ref>-auth-token`, split into `.0`, `.1`… chunks when
 * large, as JSON or as "base64-" + base64url(JSON). Older clients stored an array.
 */
export function accessTokenFromCookies(cookies: Record<string, string>): string | null {
  type Group = { whole?: string; chunks: Map<number, string> };
  const groups = new Map<string, Group>();
  for (const [name, value] of Object.entries(cookies)) {
    const m = /^(sb-.+-auth-token)(?:\.(\d+))?$/.exec(name);
    if (!m) continue;
    const g: Group = groups.get(m[1]!) ?? { chunks: new Map<number, string>() };
    if (m[2] === undefined) g.whole = value;
    else g.chunks.set(Number(m[2]), value);
    groups.set(m[1]!, g);
  }
  for (const g of groups.values()) {
    let raw = g.whole;
    if (raw === undefined && g.chunks.size) {
      raw = "";
      for (let i = 0; g.chunks.has(i); i++) raw += g.chunks.get(i);
    }
    if (!raw) continue;
    const token = parseSessionValue(raw);
    if (token) return token;
  }
  return null;
}

function parseSessionValue(raw: string): string | null {
  let text: string;
  try {
    text = decodeURIComponent(raw);
  } catch {
    return null; // malformed %-escape: no session, not a 500
  }
  if (text.startsWith("base64-")) {
    try {
      text = Buffer.from(text.slice(7), "base64url").toString("utf8");
    } catch {
      return null;
    }
  }
  try {
    const v = JSON.parse(text) as unknown;
    if (Array.isArray(v) && typeof v[0] === "string") return v[0];
    if (
      v &&
      typeof v === "object" &&
      typeof (v as { access_token?: unknown }).access_token === "string"
    )
      return (v as { access_token: string }).access_token;
  } catch {
    // not JSON: maybe the bare token
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(text)) return text;
  }
  return null;
}

export function identityFromClaims(p: JWTPayload): AuthIdentity | null {
  if (typeof p.sub !== "string" || !UUID.test(p.sub)) return null;
  const meta = (p.user_metadata ?? {}) as Record<string, unknown>;
  const app = (p.app_metadata ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const provider = str(app.provider);
  return {
    userId: p.sub,
    email: str(p.email),
    displayName: str(meta.full_name) ?? str(meta.name),
    avatarUrl: str(meta.avatar_url),
    verified:
      meta.email_verified === true ||
      (provider !== undefined && provider !== "email" && provider !== "anonymous"),
  };
}
