import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upstashRateLimiter } from "./rate-limit";

/** Every request asks the limiter first, so the limiter must never be what takes the site down. */
const limiter = (fetcher: typeof fetch) =>
  upstashRateLimiter("https://x.upstash.io/", "t", fetcher);

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => void vi.restoreAllMocks());

it("counts on Upstash", async () => {
  let n = 0;
  const rl = limiter(async () => Response.json([{ result: ++n }, { result: 1 }]));
  expect((await rl.hit("a", 2, 60_000)).ok).toBe(true);
  expect((await rl.hit("a", 2, 60_000)).ok).toBe(true);
  const r = await rl.hit("a", 2, 60_000);
  expect(r.ok).toBe(false);
  expect(r.retryAfterS).toBeGreaterThan(0);
});

it.each<[string, typeof fetch]>([
  ["answers 500", async () => new Response("", { status: 500 })],
  ["cannot be reached", async () => Promise.reject(new TypeError("fetch failed"))],
  ["answers something else", async () => new Response("<html>")],
  [
    "does not answer",
    (_url, init) =>
      new Promise((_, no) =>
        init!.signal!.addEventListener("abort", () => no(init!.signal!.reason)),
      ),
  ],
])(
  "lets people through when it %s",
  async (_what, fetcher) => {
    expect(await limiter(fetcher).hit("a", 1, 60_000)).toEqual({ ok: true, retryAfterS: 0 });
  },
  5_000,
);
