/**
 * Request and action limits (SRS §8). In memory by default (one process: dev, Docker, tests,
 * Render); Upstash REST when configured, which also shares the counters between hosts.
 */
export interface RateLimitResult {
  ok: boolean;
  retryAfterS: number;
}
export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

const MAX_KEYS = 50_000;

/**
 * One counter per key; its window starts at the first hit. A flood costs a few bytes per caller,
 * never a list of every request.
 */
export function memoryRateLimiter(now: () => number = Date.now): RateLimiter {
  const counters = new Map<string, { n: number; resetAt: number }>();
  const makeRoom = (t: number) => {
    for (const [k, v] of counters) if (v.resetAt <= t) counters.delete(k);
    // Still full of live windows: forget the oldest ones.
    const excess = counters.size - MAX_KEYS * 0.8;
    if (excess > 0) for (const k of [...counters.keys()].slice(0, excess)) counters.delete(k);
  };
  return {
    async hit(key, limit, windowMs) {
      const t = now();
      const c = counters.get(key);
      if (!c || c.resetAt <= t) {
        counters.delete(key);
        if (counters.size >= MAX_KEYS) makeRoom(t);
        counters.set(key, { n: 1, resetAt: t + windowMs });
        return { ok: true, retryAfterS: 0 };
      }
      if (c.n >= limit)
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((c.resetAt - t) / 1000)) };
      c.n += 1;
      return { ok: true, retryAfterS: 0 };
    },
  };
}

/** Fixed window on Upstash Redis over its REST API (INCR + PEXPIRE NX in one pipeline). */
export function upstashRateLimiter(
  url: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): RateLimiter {
  return {
    async hit(key, limit, windowMs) {
      const window = Math.floor(Date.now() / windowMs);
      const k = `rl:${key}:${window}`;
      const res = await fetchFn(`${url.replace(/\/$/, "")}/pipeline`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify([
          ["INCR", k],
          ["PEXPIRE", k, String(windowMs), "NX"],
        ]),
      });
      if (!res.ok) return { ok: true, retryAfterS: 0 }; // fail open: availability over strictness
      const [incr] = (await res.json()) as [{ result: number }];
      const count = Number(incr?.result ?? 0);
      const retryAfterS = Math.max(1, Math.ceil(((window + 1) * windowMs - Date.now()) / 1000));
      return { ok: count <= limit, retryAfterS };
    },
  };
}
