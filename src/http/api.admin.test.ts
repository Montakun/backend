import { beforeAll, describe, expect, it } from "vitest";
import { createTestApi, type TestApi } from "../test/api";

/** Credit (cron jobs, wallet) and admin moderation. */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

const TERRACES = "00000000-0000-4000-8000-000000000482"; // @minhthu
const BANHMI = "00000000-0000-4000-8000-000000000470"; // @phuonglinh

const ledger = () =>
  t.database.query<{ key: string; amount: number; status: string; type: string }>(
    `select l.idempotency_key as key, l.amount, l.status, l.type from credit_ledger l
     order by l.idempotency_key`,
  );

describe("cron jobs", () => {
  it("scores likes, awards the 1,000 milestone and releases due Credit; a second run changes nothing", async () => {
    const before = await t.get("/credit/wallet", "minhthu");
    expect(before.json).toMatchObject({ available: 23, pending: 100 }); // 20 + 3 signup
    expect(before.json.nextMilestones[0]).toMatchObject({
      validLikes: 997.5,
      next: { validLikes: 1000, credit: 500 },
    });

    const score = await t.call("POST", "/internal/cron/score-likes");
    expect(score.json).toMatchObject({
      job: "score-likes",
      processed: 6,
      details: {
        reasons: { full: 3, fast_like: 1, new_account: 1, self_like: 1 },
        addedValidLikes: 3.3,
      },
    });
    const award = await t.call("POST", "/internal/cron/award-milestones");
    expect(award.json).toMatchObject({
      job: "award-milestones",
      processed: 1,
      details: { credited: 500 },
    });
    const release = await t.call("POST", "/internal/cron/release-credit");
    expect(release.json).toMatchObject({
      job: "release-credit",
      processed: 1,
      details: { amount: 100 },
    });

    const snapshot = await ledger();
    const again = await t.call("POST", "/internal/cron/all");
    expect(again.json.processed).toBe(0);
    expect(again.json.details.map((d: { job: string }) => d.job)).toEqual([
      "score-likes",
      "award-milestones",
      "release-credit",
    ]);
    expect(await ledger()).toEqual(snapshot);

    const after = await t.get("/credit/wallet", "minhthu");
    expect(after.json).toMatchObject({
      available: 123,
      pending: 500,
      month: { earned: 500, cap: 1000 },
    });
    expect(after.json.nextMilestones[0]).toMatchObject({ validLikes: 1000.8, next: null });
    expect(after.json.entries.items[0]).toMatchObject({
      type: "reward",
      amount: 500,
      status: "pending",
      reason: "Milestone 1000 valid likes",
      prompt: { slug: "drone-over-the-mu-cang-chai-terraces-at-dawn-482" },
    });
    const types = (await t.get("/notifications", "minhthu")).json.items.map(
      (n: { type: string }) => n.type,
    );
    expect(types).toEqual(expect.arrayContaining(["like_milestone", "credit_available"]));

    // After the 14-day hold the 500 becomes available.
    t.advance(14 * 86_400_000 + 1000);
    expect((await t.call("POST", "/internal/cron/release-credit")).json.processed).toBe(1);
    expect((await t.get("/me", "minhthu")).json.viewer.credit).toEqual({
      available: 623,
      pending: 0,
      tryRunCost: 1,
    });
  });

  it("cuts a reward that exceeds the monthly cap (no deferral)", async () => {
    const api = await createTestApi();
    await api.call("PATCH", "/admin/settings", {
      as: "admin",
      body: { credit_user_monthly_cap: 100 },
    });
    await api.call("POST", "/internal/cron/all");
    const rows = await api.database.query<{ amount: number; source: { cutByCap?: number } }>(
      `select amount, source from credit_ledger where idempotency_key = 'reward:${TERRACES}:1000'`,
    );
    expect(rows).toEqual([
      { amount: 100, source: expect.objectContaining({ cutByCap: 400, fullAmount: 500 }) },
    ]);
  }, 30_000);

  it("is never open on a deployed demo, even with dev sign-in", async () => {
    const api = await createTestApi({
      env: {
        NODE_ENV: "production",
        AUTH_MODE: "dev",
        ALLOW_DEV_AUTH: "1",
        SESSION_SECRET: "a-session-secret-that-is-at-least-32-chars",
      },
    });
    const r = await api.call("POST", "/internal/cron/all");
    expect(r.status).toBe(401);
    expect(r.json.error.message).toMatch(/CRON_SECRET/);
  }, 30_000);

  it("needs the cron secret when one is set", async () => {
    const api = await createTestApi({ env: { CRON_SECRET: "a-very-long-cron-secret" } });
    expect((await api.call("POST", "/internal/cron/all")).status).toBe(401);
    expect(
      (
        await api.call("POST", "/internal/cron/all", {
          headers: { authorization: "Bearer wrong-secret-but-long" },
        })
      ).status,
    ).toBe(401);
    const ok = await api.call("POST", "/internal/cron/score-likes", {
      headers: { authorization: "Bearer a-very-long-cron-secret" },
    });
    expect(ok.status).toBe(200);
    expect(
      (
        await api.call("POST", "/internal/cron/nope", {
          headers: { authorization: "Bearer a-very-long-cron-secret" },
        })
      ).status,
    ).toBe(404);
  }, 30_000);
});

describe("wallet", () => {
  it("is for its owner only", async () => {
    expect((await t.get("/credit/wallet")).status).toBe(401);
    const w = await t.get("/credit/wallet?limit=1", "quanghuy");
    expect(w.headers.get("cache-control")).toBe("private, no-store");
    expect(w.json.entries.items).toHaveLength(1);
    expect(w.json.entries.nextCursor).toBeTruthy();
  });
});

describe("admin", () => {
  it("is closed to non-admins", async () => {
    expect((await t.get("/admin/queue")).status).toBe(401);
    expect((await t.get("/admin/queue", "minhthu")).status).toBe(403);
    expect(
      (await t.call("PATCH", "/admin/settings", { as: "minhthu", body: { posts_per_day: 99 } }))
        .status,
    ).toBe(403);
  });

  it("lists the queues", async () => {
    const reports = await t.get("/admin/queue?type=reports", "admin");
    expect(reports.json.items[0]).toMatchObject({
      prompt: { id: BANHMI, status: "published" },
      reports: [{ reason: "spam" }],
    });
    const flagged = await t.get("/admin/queue?type=flagged", "admin");
    expect(flagged.json.items.map((i: { prompt: { status: string } }) => i.prompt.status)).toEqual([
      "pending_review",
    ]);
    const milestone = await t.get("/admin/queue?type=milestone", "admin");
    expect(milestone.json.items.map((i: { prompt: { id: string } }) => i.prompt.id)).toContain(
      TERRACES,
    );
  });

  it("approves a reported ticket and tells the reporter", async () => {
    const r = await t.call("POST", `/admin/prompts/${BANHMI}/action`, {
      as: "admin",
      body: { action: "approve", note: "Original art" },
    });
    expect(r.json).toEqual({ status: "published" });
    expect((await t.get("/admin/queue?type=reports", "admin")).json.items).toEqual([]);
    const n = await t.get("/notifications", "moinhat");
    expect(n.json.items[0]).toMatchObject({ type: "report_result", data: { action: "approve" } });
  });

  it("removes a ticket: pending Credit revoked, available Credit clawed back (ledger stays append-only)", async () => {
    const r = await t.call("POST", `/admin/prompts/${TERRACES}/action`, {
      as: "admin",
      body: { action: "remove", note: "Stolen footage" },
    });
    expect(r.json).toEqual({ status: "removed" });
    expect((await t.get("/prompts/drone-over-the-mu-cang-chai-terraces-at-dawn-482")).status).toBe(
      404,
    );
    const rows = (await ledger()).filter(
      (x) => x.key.includes(TERRACES) || x.key.startsWith("clawback:"),
    );
    expect(rows.map((x) => [x.type, x.amount, x.status]).sort()).toEqual([
      ["clawback", -100, "available"],
      ["clawback", -20, "available"],
      ["clawback", -500, "available"],
      ["reward", 100, "available"],
      ["reward", 20, "available"],
      ["reward", 500, "available"],
    ]);
    // Only the signup Credit is left: it is not tied to the prompt.
    expect((await t.get("/me", "minhthu")).json.viewer.credit).toEqual({
      available: 3,
      pending: 0,
      tryRunCost: 1,
    });
    // Revoking again is a no-op.
    const again = await t.call("POST", "/admin/credit/revoke", {
      as: "admin",
      body: { promptId: TERRACES, note: "again" },
    });
    expect(again.json).toEqual({ revoked: 0, clawedBack: 0 });
    // Restoring brings the ticket back but not the Credit.
    expect(
      (
        await t.call("POST", `/admin/prompts/${TERRACES}/action`, {
          as: "admin",
          body: { action: "restore", note: "" },
        })
      ).json,
    ).toEqual({ status: "published" });
    expect((await t.get("/me", "minhthu")).json.viewer.credit.available).toBe(3);
  });

  it("revokes a user's pending Credit", async () => {
    expect(
      (await t.call("POST", "/admin/credit/revoke", { as: "admin", body: { note: "x" } })).status,
    ).toBe(400);
    const r = await t.call("POST", "/admin/credit/revoke", {
      as: "admin",
      body: { userId: "00000000-0000-4000-a000-000000000006", note: "Like ring" },
    });
    expect(r.json).toEqual({ revoked: 0, clawedBack: 620 }); // @khanhvy: 20 + 100 + 500
  });

  it("bans and unbans; a banned user can read but not act", async () => {
    const id = "00000000-0000-4000-a000-000000000004"; // @ducanh
    t.advance(60_000);
    await t.signIn("ducanh");
    expect(
      (
        await t.call("POST", `/admin/users/${id}/action`, {
          as: "admin",
          body: { action: "ban", note: "spam" },
        })
      ).json,
    ).toEqual({ status: "banned" });
    expect(
      (await t.call("POST", `/prompts/${BANHMI}/like`, { as: "ducanh", body: {} })).status,
    ).toBe(403);
    expect((await t.get("/prompts", "ducanh")).status).toBe(200);
    expect((await t.get("/users/ducanh")).status).toBe(404);
    expect((await t.call("POST", "/dev/sign-in", { body: { handle: "ducanh" } })).status).toBe(403);
    t.advance(60_000);
    expect(
      (
        await t.call("POST", `/admin/users/${id}/action`, {
          as: "admin",
          body: { action: "unban", note: "" },
        })
      ).json,
    ).toEqual({ status: "active" });
    expect(
      (
        await t.call("POST", "/admin/users/00000000-0000-4000-a000-000000000090/action", {
          as: "admin",
          body: { action: "ban", note: "" },
        })
      ).status,
    ).toBe(400);
  });

  it("exports the audit log as JSON pages and CSV", async () => {
    const page = await t.get("/admin/audit?limit=2", "admin");
    expect(page.json.items).toHaveLength(2);
    expect(page.json.items[0]).toMatchObject({
      actor: "admin",
      action: "unban",
      targetType: "user",
    });
    const next = await t.get(`/admin/audit?limit=50&cursor=${page.json.nextCursor}`, "admin");
    const ids = new Set([...page.json.items, ...next.json.items].map((i: { id: string }) => i.id));
    expect(ids.size).toBe(page.json.items.length + next.json.items.length);
    const actions = [...page.json.items, ...next.json.items].map(
      (i: { action: string }) => i.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(["ban", "restore", "remove", "revoke_credit", "approve"]),
    );
    const csv = await t.call("GET", "/admin/audit?format=csv", { as: "admin" });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.text.split("\r\n")[0]).toBe(
      "created_at,actor,action,target_type,target_id,reason,meta",
    );
    expect(csv.text).toContain('"Stolen footage"');
  });

  it("reads and changes settings, refusing unknown keys and bad values", async () => {
    const s = await t.get("/admin/settings", "admin");
    expect(s.json).toMatchObject({
      credit_hold_days: 14,
      report_hide_threshold: 3,
      posts_per_day: 20,
    });
    expect(
      (await t.call("PATCH", "/admin/settings", { as: "admin", body: { nope: 1 } })).status,
    ).toBe(400);
    expect(
      (await t.call("PATCH", "/admin/settings", { as: "admin", body: { credit_hold_days: -1 } }))
        .status,
    ).toBe(400);
    const r = await t.call("PATCH", "/admin/settings", {
      as: "admin",
      body: { credit_hold_days: 7, like_milestones: [{ validLikes: 10, credit: 5 }] },
    });
    expect(r.json).toMatchObject({
      credit_hold_days: 7,
      like_milestones: [{ validLikes: 10, credit: 5 }],
    });
  });
});

describe("notifications", () => {
  it("carry no Credit numbers", async () => {
    const n = await t.get("/notifications?limit=60", "minhthu");
    expect(JSON.stringify(n.json)).not.toMatch(/"(credit|amount|available|pending)"/);
  });
});
