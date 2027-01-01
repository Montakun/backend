import { beforeAll, describe, expect, it } from "vitest";
import { createTestApi, type TestApi } from "../test/api";

/** Likes, saves, comments, follows, notifications, reports, and the viewer's own account. */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

const PHO = "00000000-0000-4000-8000-000000000476"; // @baongoc
const LOTUS = "00000000-0000-4000-8000-000000000469"; // @ngochan

describe("like and save", () => {
  it("asks anonymous visitors to sign in", async () => {
    const r = await t.call("POST", `/prompts/${PHO}/like`, { body: { dwellMs: 3000 } });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe("UNAUTHENTICATED");
  });

  it("toggles a like and keeps the public count", async () => {
    const before = (await t.get(`/prompts/steaming-bowl-of-pho-slow-360-turn-476`)).json.likeCount;
    const on = await t.call("POST", `/prompts/${PHO}/like`, {
      as: "giabao",
      body: { dwellMs: 4000 },
    });
    expect(on.json).toEqual({ liked: true, likeCount: before + 1 });
    const off = await t.call("POST", `/prompts/${PHO}/like`, {
      as: "giabao",
      body: { dwellMs: 4000 },
    });
    expect(off.json).toEqual({ liked: false, likeCount: before });
    expect(
      (await t.call("POST", "/prompts/00000000-0000-4000-8000-000000000999/like", { as: "giabao" }))
        .status,
    ).toBe(404);
    expect((await t.call("POST", "/prompts/not-a-uuid/like", { as: "giabao" })).status).toBe(404);
  });

  it("toggles a save, visible in the saver's Saved tab", async () => {
    expect((await t.call("POST", `/prompts/${PHO}/save`, { as: "giabao" })).json).toEqual({
      saved: true,
    });
    expect(
      (await t.get("/users/giabao/prompts?tab=saved", "giabao")).json.items.map(
        (i: { id: string }) => i.id,
      ),
    ).toEqual([PHO]);
    expect((await t.call("POST", `/prompts/${PHO}/save`, { as: "giabao" })).json).toEqual({
      saved: false,
    });
  });
});

describe("comments", () => {
  it("adds, lists oldest first, pages, and notifies the author", async () => {
    const r = await t.call("POST", `/prompts/${PHO}/comments`, {
      as: "giabao",
      body: { body: "  Ngon quá!  " },
    });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ body: "Ngon quá!", mine: true, author: { handle: "giabao" } });
    const page1 = await t.get(`/prompts/${PHO}/comments?limit=1`);
    expect(page1.json.items[0].body).toContain("steam");
    const page2 = await t.get(`/prompts/${PHO}/comments?limit=1&cursor=${page1.json.nextCursor}`);
    expect(page2.json.items[0]).toMatchObject({ body: "Ngon quá!", mine: false });
    const n = await t.get("/notifications", "baongoc");
    expect(n.json.items[0]).toMatchObject({
      type: "comment",
      actor: { handle: "giabao" },
      prompt: { slug: "steaming-bowl-of-pho-slow-360-turn-476" },
    });
    expect((await t.get(`/prompts/steaming-bowl-of-pho-slow-360-turn-476`)).json.commentCount).toBe(
      2,
    );
  });

  it("validates the body and lets only the author or an admin delete", async () => {
    expect(
      (await t.call("POST", `/prompts/${PHO}/comments`, { as: "giabao", body: { body: "" } }))
        .status,
    ).toBe(400);
    expect(
      (
        await t.call("POST", `/prompts/${PHO}/comments`, {
          as: "giabao",
          body: { body: "x".repeat(2001) },
        })
      ).status,
    ).toBe(400);
    const c = await t.call("POST", `/prompts/${PHO}/comments`, {
      as: "giabao",
      body: { body: "delete me" },
    });
    expect((await t.call("DELETE", `/comments/${c.json.id}`, { as: "baongoc" })).status).toBe(403);
    expect((await t.call("DELETE", `/comments/${c.json.id}`, { as: "admin" })).status).toBe(204);
    expect((await t.call("DELETE", `/comments/${c.json.id}`, { as: "giabao" })).status).toBe(404);
  });
});

describe("follow and notifications", () => {
  it("toggles a follow, refuses self-follow, and notifies", async () => {
    const r = await t.call("POST", "/users/ngochan/follow", { as: "giabao" });
    expect(r.json).toEqual({ following: true, followers: 1 });
    expect(
      (await t.get("/prompts?tab=following", "giabao")).json.items.map((i: { id: string }) => i.id),
    ).toEqual([LOTUS]);
    expect((await t.call("POST", "/users/ngochan/follow", { as: "giabao" })).json).toEqual({
      following: false,
      followers: 0,
    });
    expect((await t.call("POST", "/users/giabao/follow", { as: "giabao" })).status).toBe(400);
    expect((await t.call("POST", "/users/nobody/follow", { as: "giabao" })).status).toBe(404);
  });

  it("marks notifications read, some or all", async () => {
    const me = await t.get("/me", "minhthu");
    expect(me.json.viewer.unreadNotifications).toBe(2);
    const list = await t.get("/notifications", "minhthu");
    const unreadIds = list.json.items
      .filter((i: { readAt?: string }) => !i.readAt)
      .map((i: { id: string }) => i.id);
    expect(
      (
        await t.call("POST", "/notifications/read", {
          as: "minhthu",
          body: { ids: [unreadIds[0]] },
        })
      ).json,
    ).toEqual({ unread: 1 });
    expect((await t.call("POST", "/notifications/read", { as: "minhthu", body: {} })).json).toEqual(
      { unread: 0 },
    );
    expect((await t.get("/notifications")).status).toBe(401);
  });
});

describe("reports", () => {
  it("takes one report per user and hides the ticket at 3 different reporters", async () => {
    const report = (as: string) =>
      t.call("POST", `/prompts/${LOTUS}/report`, {
        as,
        body: { reason: "copyright", note: "my photo" },
      });
    expect((await report("quanghuy")).status).toBe(201);
    expect((await report("quanghuy")).status).toBe(409);
    expect(
      (
        await t.call("POST", `/prompts/${LOTUS}/report`, {
          as: "ngochan",
          body: { reason: "spam" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await t.call("POST", `/prompts/${LOTUS}/report`, { as: "lananh", body: { reason: "nope" } }))
        .status,
    ).toBe(400);
    expect((await report("lananh")).status).toBe(201);
    expect((await t.get("/prompts/dew-on-a-lotus-leaf-dong-thap-469")).status).toBe(200);
    expect((await report("khanhvy")).status).toBe(201);
    expect((await t.get("/prompts/dew-on-a-lotus-leaf-dong-thap-469")).status).toBe(404);
    expect((await t.get("/prompts/dew-on-a-lotus-leaf-dong-thap-469", "ngochan")).json.status).toBe(
      "hidden",
    );
    const q = await t.get("/admin/queue?type=reports", "admin");
    const item = q.json.items.find((i: { prompt: { id: string } }) => i.prompt.id === LOTUS);
    expect(item.prompt.status).toBe("hidden");
    expect(item.reports).toHaveLength(3);
    const n = (await t.get("/notifications", "ngochan")).json.items;
    expect(n.find((i: { type: string }) => i.type === "moderation")).toMatchObject({
      data: { action: "hide" },
    });
  });
});

describe("my account", () => {
  it("returns null for visitors and the viewer with Credit for themselves", async () => {
    expect((await t.get("/me")).json).toEqual({ viewer: null });
    const me = await t.get("/me", "minhthu");
    expect(me.headers.get("cache-control")).toBe("private, no-store");
    expect(me.json.viewer).toMatchObject({
      handle: "minhthu",
      role: "user",
      locale: "vi",
      credit: { available: 23, pending: 100, tryRunCost: 1 },
    });
  });

  it("updates the profile and refuses a taken handle", async () => {
    expect(
      (await t.call("PATCH", "/me", { as: "vanloc", body: { handle: "MinhThu" } })).status,
    ).toBe(409);
    expect(
      (await t.call("PATCH", "/me", { as: "vanloc", body: { handle: "no spaces" } })).status,
    ).toBe(400);
    expect(
      (await t.call("PATCH", "/me", { as: "vanloc", body: { avatarUrl: "javascript:alert(1)" } }))
        .status,
    ).toBe(400);
    const r = await t.call("PATCH", "/me", {
      as: "vanloc",
      body: {
        handle: "vanloc_cantho",
        bio: "Mekong timelapses",
        links: [{ label: "Site", url: "https://example.com" }],
        locale: "vi",
      },
    });
    expect(r.json.viewer).toMatchObject({ handle: "vanloc_cantho", locale: "vi" });
    expect((await t.get("/users/vanloc_cantho")).json.bio).toBe("Mekong timelapses");
  });

  it("keeps who wants to hear about Montakun Video, with the first date, until they take it back", async () => {
    const date = async () =>
      (
        await t.database.query<{ at: Date | null }>(
          "select video_news_at as at from profiles where handle = 'quanghuy'",
        )
      )[0]!.at;
    const set = (videoNews: boolean) =>
      t.call("PATCH", "/me", { as: "quanghuy", body: { videoNews } });
    const waiting = async () => (await t.get("/admin/overview", "admin")).json.users.videoNews;

    expect((await t.get("/me", "quanghuy")).json.viewer.videoNews).toBe(false);
    expect((await set(true)).json.viewer.videoNews).toBe(true);
    const first = await date();
    expect(first).not.toBeNull();
    expect(await waiting()).toBe(1);
    t.advance(60_000);
    await set(true);
    expect(await date()).toEqual(first);
    // Another edit leaves it alone.
    await t.call("PATCH", "/me", { as: "quanghuy", body: { bio: "hi" } });
    expect(await date()).toEqual(first);
    expect((await set(false)).json.viewer.videoNews).toBe(false);
    expect(await date()).toBeNull();
    expect(await waiting()).toBe(0);
    expect((await t.call("PATCH", "/me", { body: { videoNews: true } })).status).toBe(401);
  });

  it("deletes an account: tickets hidden, pending Credit revoked, session gone", async () => {
    expect(
      (await t.call("DELETE", "/me", { as: "minhthu", body: { confirmHandle: "nope" } })).status,
    ).toBe(400);
    const r = await t.call("DELETE", "/me", { as: "minhthu", body: { confirmHandle: "minhthu" } });
    expect(r.status).toBe(204);
    expect(r.headers.get("set-cookie")).toContain("montakun_dev=;");
    expect((await t.get("/me", "minhthu")).json).toEqual({ viewer: null });
    expect((await t.get("/users/minhthu")).status).toBe(404);
    expect((await t.get("/prompts/drone-over-the-mu-cang-chai-terraces-at-dawn-482")).status).toBe(
      404,
    );
    expect((await t.call("POST", "/dev/sign-in", { body: { handle: "minhthu" } })).status).toBe(
      404,
    );
    const rows = await t.database.query<{ status: string; amount: number }>(
      "select l.status, l.amount from credit_ledger l join profiles p on p.id = l.user_id where p.handle = 'minhthu' order by l.amount",
    );
    expect(rows).toEqual([
      { status: "available", amount: 3 },
      { status: "available", amount: 20 },
      { status: "revoked", amount: 100 },
    ]);
  });
});

describe("dev sign-in", () => {
  it("lists users, signs in with an httpOnly Lax cookie, and signs out", async () => {
    const users = await t.get("/dev/users");
    expect(users.json.items.map((u: { handle: string }) => u.handle)).toContain("admin");
    const r = await t.app.request("/api/dev/sign-in", {
      method: "POST",
      body: JSON.stringify({ handle: "admin" }),
    });
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^montakun_dev=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(((await r.json()) as { viewer: { role: string } }).viewer.role).toBe("admin");
    expect((await t.call("POST", "/dev/sign-in", { body: { handle: "ghost" } })).status).toBe(404);
    const out = await t.app.request("/api/dev/sign-out", { method: "POST" });
    expect(out.status).toBe(204);
    // A forged (unsigned) cookie is ignored.
    const forged = await t.app.request("/api/me", {
      headers: { cookie: "montakun_dev=00000000-0000-4000-a000-000000000090" },
    });
    expect(await forged.json()).toEqual({ viewer: null });
  });
});
