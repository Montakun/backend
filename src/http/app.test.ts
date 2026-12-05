import { describe, expect, it } from "vitest";
import { backendEnv } from "../env";
import { createApi } from "./app";

const anon = createApi(backendEnv({ DATA_SOURCE: "mock" }));
const owner = createApi(backendEnv({ DATA_SOURCE: "mock", MOCK_VIEWER: "1" }));

describe("HTTP API (mock data)", () => {
  it("serves health without secrets", async () => {
    const res = await anon.request("/api/health");
    expect(await res.json()).toEqual({ ok: true, dataSource: "mock" });
  });

  it("pages the public feed and caches it for anonymous visitors", async () => {
    const res = await anon.request("/api/prompts?limit=5");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public");
    const page = (await res.json()) as { items: unknown[]; nextCursor: string | null };
    expect(page.items).toHaveLength(5);
    expect(page.nextCursor).toBeTruthy();
  });

  it("rejects a bad query with the SRS error shape", async () => {
    const res = await anon.request("/api/prompts?kind=nope");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BAD_REQUEST");
  });

  it("asks anonymous visitors to sign in before liking", async () => {
    const res = await anon.request("/api/prompts/x/like", { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("toggles a like for the signed-in viewer", async () => {
    const feed = (await (await owner.request("/api/prompts?limit=1")).json()) as {
      items: { id: string; likeCount: number }[];
    };
    const ticket = feed.items[0]!;
    const res = await owner.request(`/api/prompts/${ticket.id}/like`, {
      method: "POST",
      body: JSON.stringify({ dwellMs: 4000 }),
      headers: { "content-type": "application/json" },
    });
    const body = (await res.json()) as { liked: boolean; likeCount: number };
    expect(res.status).toBe(200);
    expect(Math.abs(body.likeCount - ticket.likeCount)).toBe(1);
  });

  it("counts copies anonymously and answers unknown paths as JSON", async () => {
    expect((await anon.request("/api/prompts/x/copy", { method: "POST" })).status).toBe(204);
    const res = await anon.request("/api/nope");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("returns the viewer only to that viewer", async () => {
    expect(await (await anon.request("/api/me")).json()).toEqual({ viewer: null });
    const me = (await (await owner.request("/api/me")).json()) as { viewer: { handle: string } };
    expect(me.viewer.handle).toBe("minhthu");
  });

  it("serves one ticket by slug and adds Credit only for its owner", async () => {
    const feed = (await (await anon.request("/api/prompts?limit=60")).json()) as {
      items: { slug: string; author: { handle: string } }[];
    };
    const mine = feed.items.find((p) => p.author.handle === "minhthu")!;
    const asAnon = (await (await anon.request(`/api/prompts/${mine.slug}`)).json()) as object;
    const asOwner = (await (await owner.request(`/api/prompts/${mine.slug}`)).json()) as object;
    expect(asAnon).not.toHaveProperty("creditEarned");
    expect(asOwner).toHaveProperty("creditEarned");
    expect((await anon.request("/api/prompts/no-such-ticket")).status).toBe(404);
    const serial = (await (await anon.request("/api/prompts/latest-serial")).json()) as {
      serial: number;
    };
    expect(serial.serial).toBeGreaterThan(0);
  });
});
