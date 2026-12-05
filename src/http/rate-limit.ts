/**
 * Mutation rate limiting (SRS §8: per user, Upstash in production).
 * In memory by default (one process: dev, Docker, tests); Upstash REST when configured.
 */
export interface RateLimitResult {
  ok: boolean;
  retryAfterS: number;
}
export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

/** Sliding window log per key. */
export function memoryRateLimiter(now: () => number = Date.now): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    async hit(key, limit, windowMs) {
      const t = now();
      const list = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
      if (list.length >= limit) {
        hits.set(key, list);
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((list[0]! + windowMs - t) / 1000)) };
      }
      list.push(t);
      hits.set(key, list);
      if (hits.size > 50_000) for (const k of [...hits.keys()].slice(0, 10_000)) hits.delete(k);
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
