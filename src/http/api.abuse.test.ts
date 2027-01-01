import { describe, expect, it } from "vitest";
import { createTestApi } from "../test/api";
import { ipBucket } from "./edge";
import { memoryRateLimiter } from "./rate-limit";

/** What keeps floods, forged addresses and scripts away (edge.ts, limits.ts, rate-limit.ts). */
const EDGE_SECRET = "e".repeat(40);
const site = (ip?: string) => ({
  "x-montakun-edge": EDGE_SECRET,
  ...(ip ? { "x-montakun-client-ip": ip } : {}),
});

describe("edge lock", () => {
  it("answers only the website, the monitor and token jobs once EDGE_SECRET is set", async () => {
    const t = await createTestApi({ env: { EDGE_SECRET } });
    const status = async (path: string, headers = {}) =>
      (await t.call("GET", path, { headers })).status;
    expect(await status("/prompts")).toBe(403);
    expect(await status("/prompts", { "x-montakun-edge": "wrong" })).toBe(403);
    expect(await status("/prompts", site())).toBe(200);
    expect(await status("/health")).toBe(200);
    expect((await t.call("POST", "/internal/cron/score-likes")).status).toBe(200);
    // Open, but the message must be signed (or, as here, the provider must send webhooks at all).
    expect((await t.call("POST", "/webhooks/mock")).status).toBe(404);
  }, 60_000);

  it("limits one address, whatever it claims in other headers, and leaves the rest alone", async () => {
    const t = await createTestApi({ env: { EDGE_SECRET, IP_LIMIT_PER_MINUTE: "3" } });
    const hit = async (ip?: string, extra = {}) =>
      (await t.call("GET", "/prompts?limit=1", { headers: { ...site(ip), ...extra } })).status;
    const got = [];
    for (let i = 0; i < 4; i++) got.push(await hit("1.2.3.4", { "x-forwarded-for": `9.9.9.${i}` }));
    expect(got).toEqual([200, 200, 200, 429]);
    expect(await hit("1.2.3.5")).toBe(200);
    // Pages the website renders for everybody carry no visitor.
    for (let i = 0; i < 5; i++) expect(await hit()).toBe(200);
  }, 60_000);

  it("does not trust a client address without the secret", async () => {
    const t = await createTestApi({ env: { IP_LIMIT_PER_MINUTE: "1" } });
    for (let i = 0; i < 3; i++)
      expect(
        (
          await t.call("GET", "/prompts?limit=1", {
            headers: { "x-montakun-client-ip": "1.2.3.4" },
          })
        ).status,
      ).toBe(200);
  }, 60_000);
});

describe("limits", () => {
  it("refuses at once when too much is in flight, but still answers the monitor", async () => {
    const t = await createTestApi({ env: { MAX_IN_FLIGHT: "2" } });
    const all = await Promise.all(
      Array.from({ length: 6 }, () => t.call("GET", "/prompts?limit=1")),
    );
    const codes = all.map((r) => r.status).sort();
    expect(codes).toEqual([200, 200, 503, 503, 503, 503]);
    expect(all.find((r) => r.status === 503)!.headers.get("retry-after")).toBe("5");
    expect((await t.get("/prompts?limit=1")).status).toBe(200);
  }, 60_000);

  it("slows down an account that comments like a script", async () => {
    const t = await createTestApi();
    const id = (await t.get("/prompts?limit=1")).json.items[0].id;
    const codes = [];
    for (let i = 0; i < 7; i++)
      codes.push(
        (
          await t.call("POST", `/prompts/${id}/comments`, {
            as: "minhthu",
            body: { body: `hay ${i}` },
          })
        ).status,
      );
    expect(codes).toEqual([201, 201, 201, 201, 201, 201, 429]);
  }, 60_000);

  it("counts a copy once an hour per visitor", async () => {
    const t = await createTestApi();
    const p = (await t.get("/prompts?limit=1")).json.items[0];
    const copies = async () => (await t.get(`/prompts/${p.slug}`)).json.copyCount as number;
    const before = await copies();
    for (let i = 0; i < 3; i++)
      expect(
        (await t.call("POST", `/prompts/${p.id}/copy`, { as: "minhthu", body: {} })).status,
      ).toBe(204);
    expect(await copies()).toBe(before + 1);
  }, 60_000);
});

describe("rate limiter", () => {
  it("opens a new window when the old one is over", async () => {
    let now = 0;
    const r = memoryRateLimiter(() => now);
    expect((await r.hit("a", 1, 1000)).ok).toBe(true);
    now = 400;
    expect(await r.hit("a", 1, 1000)).toEqual({ ok: false, retryAfterS: 1 });
    now = 1000;
    expect((await r.hit("a", 1, 1000)).ok).toBe(true);
  });

  it("treats an IPv6 /64 as one caller", () => {
    expect(ipBucket("2001:db8:1:2:aaaa::1")).toBe(ipBucket("2001:0db8:1:2::9"));
    expect(ipBucket("2001:db8:1:3::1")).not.toBe(ipBucket("2001:db8:1:2::1"));
    expect(ipBucket("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
});
