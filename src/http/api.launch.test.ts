import { beforeAll, describe, expect, it } from "vitest";
import { backendEnv } from "../env";
import { createTestApi, type TestApi } from "../test/api";
import { errorWindow } from "./error-window";

/** Mixed home feed, admin overview, CORS and the monitor's health check. */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

type Item = { id: string; kind: string };
async function wholeFeed(query: string, limit = 3) {
  const items: Item[] = [];
  let cursor: string | null = null;
  do {
    const r: { status: number; json: { items: Item[]; nextCursor: string | null } } = await t.get(
      `/prompts?${query}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    expect(r.status).toBe(200);
    items.push(...r.json.items);
    cursor = r.json.nextCursor;
  } while (cursor);
  return items;
}

describe("GET /prompts?tab=mix", () => {
  it("pages through every public prompt exactly once", async () => {
    const mixed = (await wholeFeed("tab=mix")).map((p) => p.id);
    const newest = (await wholeFeed("tab=new", 60)).map((p) => p.id);
    expect(new Set(mixed).size).toBe(mixed.length);
    expect([...mixed].sort()).toEqual([...newest].sort());
  });

  it("gives another order on another visit", async () => {
    const orders = new Set<string>();
    for (let i = 0; i < 5; i++)
      orders.add((await wholeFeed("tab=mix", 60)).map((p) => p.id).join());
    expect(orders.size).toBeGreaterThan(1);
  });

  it("keeps the filters", async () => {
    const images = await wholeFeed("tab=mix&kind=image");
    expect(images.length).toBeGreaterThan(0);
    expect(images.every((p) => p.kind === "image")).toBe(true);
  });

  it("starts with several kinds even when one kind was imported in bulk", async () => {
    const own = await createTestApi();
    await own.database.exec(`
      insert into prompts (slug, author_id, kind, title, prompt_text, lang, model, status, published_at)
      select 'bulk-' || n, (select id from profiles where handle = 'minhthu'), 'agent',
        'Bulk ' || n, 'text', 'en', 'Claude', 'published', timestamptz '2026-12-04 00:00:00Z'
      from generate_series(1, 200) n`);
    const first = (await own.get("/prompts?tab=mix&limit=12")).json.items as Item[];
    expect(first.filter((p) => p.kind === "agent").length).toBeLessThanOrEqual(6);
    expect(new Set(first.map((p) => p.kind)).size).toBeGreaterThanOrEqual(3);

    // Liked prompts come up first far more often than the 1-in-200 of a plain shuffle.
    await own.database.exec(`update prompts set like_count = 500 where slug = 'bulk-7'`);
    let hits = 0;
    for (let i = 0; i < 40; i++) {
      const r = await own.get("/prompts?tab=mix&kind=agent&limit=12");
      if ((r.json.items as { slug: string }[]).some((p) => p.slug === "bulk-7")) hits++;
    }
    expect(hits).toBeGreaterThan(16);
  }, 60_000);

  it("refuses a broken cursor", async () => {
    expect((await t.get("/prompts?tab=mix&cursor=abc")).status).toBe(400);
  });
});

describe("GET /admin/overview", () => {
  it("is for admins only", async () => {
    expect((await t.get("/admin/overview")).status).toBe(401);
    expect((await t.get("/admin/overview", "minhthu")).status).toBe(403);
  });

  it("counts members, prompts by kind and the last 14 days", async () => {
    const r = await t.get("/admin/overview", "admin");
    expect(r.status).toBe(200);
    const { users, prompts, daily } = r.json;
    const [row] = await t.database.query<{ users: number; prompts: number }>(
      `select (select count(*)::int from profiles where status <> 'deleted') as users,
        (select count(*)::int from prompts where status = 'published' and deleted_at is null) as prompts`,
    );
    expect(users.total).toBe(row!.users);
    expect(users.contributors).toBeGreaterThan(0);
    expect(users.contributors).toBeLessThanOrEqual(users.total);
    expect(prompts.total).toBe(row!.prompts);
    const kinds = Object.values(prompts.byKind as Record<string, number>);
    expect(kinds.reduce((a, b) => a + b, 0)).toBe(prompts.total);
    expect(prompts.imported + prompts.byMembers).toBe(prompts.total);
    expect(daily).toHaveLength(14);
  });
});

describe("CORS", () => {
  const preflight = (origin: string) =>
    t.app.request("/api/prompts", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "GET" },
    });
  it("allows montakun.com and nobody else", async () => {
    const ok = await preflight("https://montakun.com");
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://montakun.com");
    expect(ok.headers.get("access-control-allow-credentials")).toBeNull();
    const no = await preflight("https://evil.example");
    expect(no.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("GET /health", () => {
  it("reports the host, and the database when asked", async () => {
    const plain = await t.get("/health");
    expect(plain.json).toMatchObject({ ok: true, host: "local", errors10m: 0 });
    expect(plain.json).not.toHaveProperty("dbOk");
    expect((await t.get("/health?deep=1")).json).toMatchObject({ ok: true, dbOk: true });
  });

  it("names the PC, and a hosting service before it", () => {
    expect(backendEnv({ MONTAKUN_PC: "1" }).host).toBe("pc");
    expect(backendEnv({ MONTAKUN_PC: "1", RENDER: "true" }).host).toBe("render");
  });

  it("answers 503 when the database is gone", async () => {
    const own = await createTestApi();
    expect((await own.get("/health")).status).toBe(200);
    await own.database.close();
    const r = await own.get("/health?deep=1");
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ ok: false, dbOk: false });
  }, 60_000);

  it("forgets errors after the window", () => {
    let now = 0;
    const w = errorWindow(1000, () => now);
    w.add();
    w.add();
    expect(w.count()).toBe(2);
    now = 1001;
    expect(w.count()).toBe(0);
  });
});
