import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backendEnv } from "../env";
import { createApi, type ApiOptions } from "../http/app";
import { createTestDb, TEST_NOW } from "./db";

export { TEST_NOW };

/**
 * A fresh API over its own PGlite + seed, with a fixed clock, local uploads in a temp folder
 * and dev sign-in. One per test file (or per test when a test needs a clean slate).
 */
export async function createTestApi(
  opts: Omit<ApiOptions, "database" | "env"> & { env?: Record<string, string> } = {},
) {
  const database = await createTestDb();
  let clock = TEST_NOW.getTime();
  const env = backendEnv({
    NODE_ENV: "test",
    UPLOAD_DIR: mkdtempSync(join(tmpdir(), "montakun-uploads-")),
    ...opts.env,
  });
  const app = createApi({ now: () => new Date(clock), ...opts, env, database });
  const cookies = new Map<string, string>();

  async function signIn(handle: string) {
    if (cookies.has(handle)) return cookies.get(handle)!;
    const res = await app.request("/api/dev/sign-in", {
      method: "POST",
      body: JSON.stringify({ handle }),
    });
    if (res.status !== 200) throw new Error(`sign-in ${handle}: ${res.status} ${await res.text()}`);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    cookies.set(handle, cookie);
    return cookie;
  }

  /** Request as `as` (a handle) or anonymously; JSON body in, parsed JSON out. */
  async function call<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any
    method: string,
    path: string,
    o: { as?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { ...o.headers };
    if (o.as) headers.cookie = await signIn(o.as);
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(`/api${path}`, {
      method,
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    const text = await res.text();
    let json: T = undefined as T;
    try {
      json = text ? (JSON.parse(text) as T) : json;
    } catch {
      // not JSON (CSV, files)
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  return {
    app,
    database,
    db: database.db,
    env,
    signIn,
    call,
    get: <T = any>(path: string, as?: string) => call<T>("GET", path, { as }), // eslint-disable-line @typescript-eslint/no-explicit-any
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => new Date(clock),
  };
}
export type TestApi = Awaited<ReturnType<typeof createTestApi>>;

/** Keys anywhere in a JSON value, for "no Credit in public payloads" checks. */
export function allKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      allKeys(x, out);
    }
  return out;
}

export const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
