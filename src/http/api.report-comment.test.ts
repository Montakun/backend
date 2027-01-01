import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** Reports of comments: the rules for prompts and blog posts, and the admin's queue. */
let t: TestApi;
let prompt: { id: string; slug: string };
let id: string;
const writer = "baongoc";

beforeAll(async () => {
  t = await createTestApi();
  const [p] = await t.db.select().from(s.prompts).where(eq(s.prompts.serial, 481));
  prompt = p!;
}, 60_000);
beforeEach(async () => {
  await t.db.delete(s.reports);
  await t.db.delete(s.notifications);
  await t.db.delete(s.moderationActions);
  await t.db.delete(s.comments);
  await t.db.update(s.prompts).set({ commentCount: 0 });
  id = (await comment(writer, "Buy followers at spam dot example")).json.id;
});

const comment = (as: string, body: string) =>
  t.call("POST", `/prompts/${prompt.id}/comments`, { as, body: { body } });
const report = (as: string | undefined, reason = "spam", note?: string) =>
  t.call("POST", `/comments/${id}/report`, { as, body: { reason, ...(note ? { note } : {}) } });
const visible = async () =>
  (await t.get(`/prompts/${prompt.id}/comments`)).json.items.map((c: { id: string }) => c.id);
const count = async () => (await t.get(`/prompts/${prompt.slug}`)).json.commentCount;
const queue = async (q: string) =>
  (await t.get(`/admin/comments?queue=${q}`, "admin")).json.items as {
    id: string;
    status: string;
    reports: { reason: string; note?: string; reporter: { handle: string } }[];
  }[];
const act = (action: string, as = "admin") =>
  t.call("POST", `/admin/comments/${id}/action`, { as, body: { action, note: "checked" } });
const notes = async (handle: string) =>
  (await t.get("/notifications", handle)).json.items as {
    type: string;
    data: { status?: string; comment?: { excerpt: string } };
  }[];

describe("reporting a comment", () => {
  it("takes one report per person, not from its writer and not from guests", async () => {
    expect((await report(undefined)).status).toBe(401);
    expect((await report(writer)).status).toBe(400);
    expect((await report("minhthu", "rude")).status).toBe(400);
    expect((await report("minhthu", "spam", "sells followers")).status).toBe(201);
    expect((await report("minhthu")).status).toBe(409);
    expect(await visible()).toEqual([id]);
    expect(await queue("reported")).toMatchObject([
      {
        id,
        status: "published",
        reports: [{ reason: "spam", note: "sells followers", reporter: { handle: "minhthu" } }],
      },
    ]);
    expect((await t.get("/admin/overview", "admin")).json.queues.comments).toBe(1);
  });

  it("hides it after three people, tells the writer about the comment and keeps the count right", async () => {
    await comment("lananh", "Lovely light");
    expect(await count()).toBe(2);
    for (const who of ["minhthu", "lananh", "khanhvy"]) await report(who);
    expect(await visible()).not.toContain(id);
    expect(await count()).toBe(1);
    expect(await notes(writer)).toMatchObject([{ type: "moderation", data: { status: "hidden" } }]);
    expect((await notes(writer))[0]!.data.comment!.excerpt).toContain("Buy followers");
    // Gone for readers, so there is nothing left to report.
    expect((await report("vanloc")).status).toBe(404);
    // Still waiting for a person to decide.
    expect(await queue("reported")).toHaveLength(1);
    expect(await queue("hidden")).toHaveLength(1);
  });

  it("does not count a hidden comment again when it is deleted", async () => {
    await comment("lananh", "Lovely light");
    await act("hide");
    expect(await count()).toBe(1);
    expect((await t.call("DELETE", `/comments/${id}`, { as: writer })).status).toBe(204);
    expect(await count()).toBe(1);
  });
});

describe("the admin's decision", () => {
  it("is for admins only", async () => {
    expect((await act("hide", "minhthu")).status).toBe(403);
    expect((await t.get("/admin/comments", "minhthu")).status).toBe(403);
  });

  it("shows a comment again that is fine, and tells everybody", async () => {
    for (const who of ["minhthu", "lananh", "khanhvy"]) await report(who);
    expect((await act("approve")).json).toEqual({ status: "published" });
    expect(await visible()).toEqual([id]);
    expect(await count()).toBe(1);
    expect(await queue("reported")).toEqual([]);
    expect((await notes("minhthu"))[0]).toMatchObject({
      type: "report_result",
      data: { status: "published" },
    });
    expect((await notes(writer)).map((n) => n.data.status).sort()).toEqual(["hidden", "published"]);
    // Doing it again changes nothing.
    await act("approve");
    expect(await count()).toBe(1);
    expect(await notes(writer)).toHaveLength(2);
  });

  it("hides one that is not, and writes it in the audit log", async () => {
    await report("minhthu");
    expect((await act("hide")).json).toEqual({ status: "hidden" });
    expect(await visible()).toEqual([]);
    expect(await queue("reported")).toEqual([]);
    expect((await queue("hidden")).map((c) => c.status)).toEqual(["hidden"]);
    const log = (await t.get("/admin/audit", "admin")).json.items;
    expect(log[0]).toMatchObject({
      actor: "admin",
      action: "hide",
      targetType: "comment",
      targetId: id,
      reason: "checked",
    });
  });
});
