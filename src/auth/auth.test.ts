import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { backendEnv } from "../env";
import { memoryRateLimiter } from "../http/rate-limit";
import { createTestApi } from "../test/api";
import { accessTokenFromCookies } from "./index";

const SECRET = "test-supabase-jwt-secret-at-least-32-characters";
const LONG = "a-session-secret-that-is-at-least-32-chars";
const MINHTHU = "00000000-0000-4000-a000-000000000001";
const NEW_USER = "99999999-9999-4999-8999-999999999999";

const token = (
  sub: string,
  o: { secret?: string; aud?: string; exp?: string; meta?: object; iss?: string } = {},
) => {
  const jwt = new SignJWT({
    email: "someone@example.com",
    role: "authenticated",
    user_metadata: { full_name: "Some One", email_verified: true, ...o.meta },
    app_metadata: { provider: "email" },
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setAudience(o.aud ?? "authenticated")
    .setIssuedAt()
    .setExpirationTime(o.exp ?? "1h");
  return (o.iss ? jwt.setIssuer(o.iss) : jwt).sign(new TextEncoder().encode(o.secret ?? SECRET));
};

describe("environment", () => {
  it("defaults to dev sign-in locally and Supabase in production", () => {
    expect(backendEnv({}).AUTH_MODE).toBe("dev");
    expect(
      backendEnv({ NODE_ENV: "production", SUPABASE_JWT_SECRET: SECRET, SESSION_SECRET: LONG })
        .AUTH_MODE,
    ).toBe("supabase");
  });
  it("refuses dev sign-in in production unless ALLOW_DEV_AUTH=1", () => {
    expect(() =>
      backendEnv({ NODE_ENV: "production", AUTH_MODE: "dev", SESSION_SECRET: LONG }),
    ).toThrow(/ALLOW_DEV_AUTH/);
    expect(
      backendEnv({
        NODE_ENV: "production",
        AUTH_MODE: "dev",
        ALLOW_DEV_AUTH: "1",
        SESSION_SECRET: LONG,
      }).AUTH_MODE,
    ).toBe("dev");
    expect(() => backendEnv({ AUTH_MODE: "supabase" })).toThrow(/SUPABASE_JWT_SECRET/);
  });
  it("refuses the demo seed in production and on Supabase-hosted databases", () => {
    const prod = {
      NODE_ENV: "production",
      SUPABASE_JWT_SECRET: SECRET,
      UPLOAD_SIGNING_SECRET: LONG,
    };
    expect(() => backendEnv({ ...prod, SEED: "1" })).toThrow(/SEED is refused in production/);
    expect(backendEnv({ ...prod, SEED: "0" }).SEED).toBe(false);
    // The Docker demo (dev sign-in on a local Postgres) keeps its seed.
    const demo = {
      NODE_ENV: "production",
      AUTH_MODE: "dev",
      ALLOW_DEV_AUTH: "1",
      SESSION_SECRET: LONG,
    };
    expect(backendEnv({ ...demo, SEED: "1" }).SEED).toBe(true);
    const supabaseDb = "postgres://u:p@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres";
    expect(() => backendEnv({ DATABASE_URL: supabaseDb, SEED: "1" })).toThrow(/Supabase-hosted/);
    expect(backendEnv({ DATABASE_URL: supabaseDb, SEED: "1", ALLOW_DEMO_SEED: "1" }).SEED).toBe(
      true,
    );
    expect(backendEnv({ DATABASE_URL: "postgres://u:p@localhost:5432/db", SEED: "1" }).SEED).toBe(
      true,
    );
  });
  it("treats any Vercel deployment as production", () => {
    expect(() => backendEnv({ VERCEL_ENV: "preview", AUTH_MODE: "dev" })).toThrow(/ALLOW_DEV_AUTH/);
    const env = backendEnv({
      VERCEL_ENV: "preview",
      SUPABASE_JWT_SECRET: SECRET,
      SESSION_SECRET: LONG,
    });
    expect(env.AUTH_MODE).toBe("supabase");
    expect(env.deployed).toBe(true);
  });
  it("refuses weak or missing signing secrets once deployed", () => {
    const demo = { NODE_ENV: "production", AUTH_MODE: "dev", ALLOW_DEV_AUTH: "1" };
    expect(() => backendEnv({ ...demo, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
    expect(() => backendEnv({ ...demo })).toThrow(/SESSION_SECRET/);
    // Supabase sign-in with local uploads: the upload links still need a real HMAC key.
    const supa = { NODE_ENV: "production", SUPABASE_JWT_SECRET: SECRET };
    expect(() => backendEnv(supa)).toThrow(/UPLOAD_SIGNING_SECRET/);
    expect(backendEnv({ ...supa, UPLOAD_SIGNING_SECRET: LONG }).AUTH_MODE).toBe("supabase");
    // With R2 there are no local upload links to sign.
    expect(
      backendEnv({
        ...supa,
        R2_ACCOUNT_ID: "a",
        R2_ACCESS_KEY_ID: "b",
        R2_SECRET_ACCESS_KEY: "c",
        R2_BUCKET: "d",
      }).AUTH_MODE,
    ).toBe("supabase");
  });
});

describe("Supabase session cookie", () => {
  it("treats a malformed cookie as no session instead of throwing (no 500)", () => {
    expect(accessTokenFromCookies({ "sb-abc-auth-token": "%E0%A4%A" })).toBeNull();
  });
  it("reads plain, base64- and chunked cookies", () => {
    const session = JSON.stringify({ access_token: "a.b.c", refresh_token: "r" });
    expect(accessTokenFromCookies({ "sb-abc-auth-token": session })).toBe("a.b.c");
    const b64 = `base64-${Buffer.from(session).toString("base64url")}`;
    expect(accessTokenFromCookies({ "sb-abc-auth-token": b64 })).toBe("a.b.c");
    expect(
      accessTokenFromCookies({
        "sb-abc-auth-token.1": b64.slice(20),
        "sb-abc-auth-token.0": b64.slice(0, 20),
      }),
    ).toBe("a.b.c");
    expect(accessTokenFromCookies({ "sb-abc-auth-token": JSON.stringify(["x.y.z", "r"]) })).toBe(
      "x.y.z",
    );
    expect(accessTokenFromCookies({ other: "1" })).toBeNull();
  });
});

describe("AUTH_MODE=supabase", () => {
  it("verifies the JWT from a Bearer header or the session cookie, and creates a profile for a new user", async () => {
    const t = await createTestApi({ env: { AUTH_MODE: "supabase", SUPABASE_JWT_SECRET: SECRET } });
    const me = (headers: Record<string, string>) => t.call("GET", "/me", { headers });

    expect((await me({ authorization: `Bearer ${await token(MINHTHU)}` })).json.viewer.handle).toBe(
      "minhthu",
    );
    const session = JSON.stringify({ access_token: await token(MINHTHU) });
    const b64 = `base64-${Buffer.from(session).toString("base64url")}`;
    const cookie = `sb-proj-auth-token.0=${b64.slice(0, 100)}; sb-proj-auth-token.1=${b64.slice(100)}`;
    expect((await me({ cookie })).json.viewer.handle).toBe("minhthu");

    // Bad signature, wrong audience, expired: anonymous.
    expect(
      (await me({ authorization: `Bearer ${await token(MINHTHU, { secret: "x".repeat(40) })}` }))
        .json.viewer,
    ).toBeNull();
    expect(
      (await me({ authorization: `Bearer ${await token(MINHTHU, { aud: "anon" })}` })).json.viewer,
    ).toBeNull();
    expect(
      (await me({ authorization: `Bearer ${await token(MINHTHU, { exp: "-1m" })}` })).json.viewer,
    ).toBeNull();
    expect(
      (
        await t.call("POST", `/prompts/00000000-0000-4000-8000-000000000476/like`, {
          headers: { authorization: "Bearer junk" },
        })
      ).status,
    ).toBe(401);

    const fresh = await me({ authorization: `Bearer ${await token(NEW_USER)}` });
    expect(fresh.json.viewer).toMatchObject({
      id: NEW_USER,
      handle: "someone",
      displayName: "Some One",
      credit: { available: 3, pending: 0, tryRunCost: 1 }, // signup try-runs
    });
    // Dev sign-in does not exist in this mode.
    expect((await t.call("POST", "/dev/sign-in", { body: { handle: "minhthu" } })).status).toBe(
      404,
    );
    expect((await t.get("/health")).json.auth).toBe("supabase");
  }, 30_000);
});

describe("Supabase issuer", () => {
  it("accepts only tokens issued by the configured project", async () => {
    const t = await createTestApi({
      env: {
        AUTH_MODE: "supabase",
        SUPABASE_JWT_SECRET: SECRET,
        NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co/",
      },
    });
    const me = async (o: { iss?: string }) =>
      (
        await t.call("GET", "/me", {
          headers: { authorization: `Bearer ${await token(MINHTHU, o)}` },
        })
      ).json.viewer;
    expect((await me({ iss: "https://proj.supabase.co/auth/v1" }))?.handle).toBe("minhthu");
    expect(await me({ iss: "https://other.supabase.co/auth/v1" })).toBeNull();
    expect(await me({})).toBeNull(); // no iss at all
  }, 30_000);
});

describe("client IP", () => {
  const copy = (t: Awaited<ReturnType<typeof createTestApi>>, ip: string) =>
    t.call("POST", "/prompts/00000000-0000-4000-8000-000000000476/copy", {
      headers: { "x-forwarded-for": ip },
    });

  it("ignores X-Forwarded-For unless TRUST_PROXY is on", async () => {
    const t = await createTestApi({ env: { RATE_LIMIT_PER_MINUTE: "1" } });
    expect(t.env.trustProxy).toBe(false);
    expect((await copy(t, "203.0.113.1")).status).toBe(204);
    // A new forged address does not buy a new bucket.
    expect((await copy(t, "203.0.113.2")).status).toBe(429);
  }, 30_000);

  it("uses the first forwarded hop behind a trusted proxy (default on Vercel)", async () => {
    expect(backendEnv({ VERCEL: "1", VERCEL_ENV: "development" }).trustProxy).toBe(true);
    expect(
      backendEnv({ VERCEL: "1", VERCEL_ENV: "development", TRUST_PROXY: "0" }).trustProxy,
    ).toBe(false);
    const t = await createTestApi({ env: { RATE_LIMIT_PER_MINUTE: "1", TRUST_PROXY: "1" } });
    expect((await copy(t, "203.0.113.1, 10.0.0.1")).status).toBe(204);
    expect((await copy(t, "203.0.113.2")).status).toBe(204);
    expect((await copy(t, "203.0.113.1")).status).toBe(429);
  }, 30_000);

  it("reads only Fly-Client-IP on Fly.io (X-Forwarded-For can be forged there)", async () => {
    expect(backendEnv({ FLY_APP_NAME: "montakun-backend" }).trustProxy).toBe(true);
    const t = await createTestApi({
      env: { RATE_LIMIT_PER_MINUTE: "1", FLY_APP_NAME: "montakun-backend" },
    });
    const flyCopy = (flyIp: string, forged: string) =>
      t.call("POST", "/prompts/00000000-0000-4000-8000-000000000476/copy", {
        headers: { "fly-client-ip": flyIp, "x-forwarded-for": forged },
      });
    expect((await flyCopy("198.51.100.7", "203.0.113.1")).status).toBe(204);
    // A forged X-Forwarded-For does not buy a new bucket.
    expect((await flyCopy("198.51.100.7", "203.0.113.2")).status).toBe(429);
    expect((await flyCopy("198.51.100.8", "203.0.113.2")).status).toBe(204);
  }, 30_000);
});

describe("rate limiting", () => {
  it("slides a window per key", async () => {
    let now = 0;
    const rl = memoryRateLimiter(() => now);
    expect((await rl.hit("k", 2, 1000)).ok).toBe(true);
    expect((await rl.hit("k", 2, 1000)).ok).toBe(true);
    expect(await rl.hit("k", 2, 1000)).toEqual({ ok: false, retryAfterS: 1 });
    expect((await rl.hit("other", 2, 1000)).ok).toBe(true);
    now = 1001;
    expect((await rl.hit("k", 2, 1000)).ok).toBe(true);
  });

  it("answers 429 RATE_LIMITED with Retry-After on too many mutations", async () => {
    const t = await createTestApi({ env: { RATE_LIMIT_PER_MINUTE: "3" } });
    const copy = () =>
      t.call("POST", "/prompts/00000000-0000-4000-8000-000000000476/copy", {
        headers: { "x-forwarded-for": "203.0.113.9" },
      });
    for (let i = 0; i < 3; i++) expect((await copy()).status).toBe(204);
    const r = await copy();
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe("RATE_LIMITED");
    expect(r.headers.get("retry-after")).toBeTruthy();
    // Reads are not limited.
    expect((await t.get("/prompts?limit=1")).status).toBe(200);
  }, 30_000);
});
