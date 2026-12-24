import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { AiQuotaError, createSystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** Blog posts: read by the system LLM before they are public, admin queue, reports. */
let t: TestApi;
let llm: "valid" | "invalid" | "down" | "quota" = "valid";
let asked: { kind: string; promptText: string }[] = [];

beforeAll(async () => {
  const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
  t = await createTestApi({
    env: { PUBLISH_VERIFY: "1" },
    ai: {
      ...mock,
      verifier: {
        model: "test",
        verify: async (input) => {
          asked.push(input);
          if (llm === "down") throw new Error("down");
          if (llm === "quota") throw new AiQuotaError("quota");
          return { verdict: llm, reasons: [`because ${llm}`], summary: llm };
        },
      },
    },
  });
}, 60_000);

const BODY =
  "## Three months with an agent\n\nI let an **agent** write our release notes. It saved hours, then [invented](https://example.com) a feature nobody built.";
const post = async (as: string, verdict: typeof llm = "valid", extra = {}) => {
  llm = verdict;
  return t.call("POST", "/articles", {
    as,
    body: { title: "What an agent taught me", body: BODY, tags: ["Release Notes"], ...extra },
  });
};
const slugs = async (path = "/articles", as?: string) =>
  (await t.get(path, as)).json.items.map((i: { slug: string }) => i.slug) as string[];

describe("blog posts", () => {
  it("publishes a valid post with a plain excerpt, for everyone", async () => {
    asked = [];
    const r = await post("minhthu");
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ status: "published", check: { verdict: "valid" } });
    expect(asked).toMatchObject([{ kind: "article", promptText: BODY }]);
    const [first] = (await t.get("/articles")).json.items;
    expect(first).toMatchObject({
      slug: r.json.slug,
      lang: "en",
      tags: ["release-notes"],
      author: { handle: "minhthu" },
    });
    expect(first.excerpt).toBe(
      "I let an agent write our release notes. It saved hours, then invented a feature nobody built.",
    );
    const one = await t.get(`/articles/${r.json.slug}`);
    expect(one.json.body).toBe(BODY);
    expect(one.json.check).toBeUndefined();
    expect(await slugs("/articles?author=minhthu&tag=release-notes")).toContain(r.json.slug);
    expect(await slugs("/articles?author=giabao")).toEqual([]);
  });

  it("comes in the reader's language when the post has it, and drops it after an edit", async () => {
    const r = await post("minhthu");
    const read = async (locale: string) =>
      (await t.get(`/articles/${r.json.slug}?locale=${locale}`)).json;
    expect(await read("vi")).toMatchObject({ lang: "en", title: "What an agent taught me" });
    await t.db
      .update(s.articles)
      .set({ translation: { title: "Agent dạy tôi điều gì", body: "Bản tiếng Việt." } })
      .where(eq(s.articles.id, r.json.id));
    expect(await read("vi")).toMatchObject({
      lang: "vi",
      title: "Agent dạy tôi điều gì",
      body: "Bản tiếng Việt.",
    });
    expect(await read("en")).toMatchObject({ lang: "en", body: BODY });
    const listed = (await t.get("/articles?locale=vi")).json.items.find(
      (i: { id: string }) => i.id === r.json.id,
    );
    expect(listed).toMatchObject({ lang: "vi", excerpt: "Bản tiếng Việt." });
    expect((await t.get("/articles?locale=fr")).status).toBe(400);

    await t.call("PATCH", `/articles/${r.json.id}`, {
      as: "minhthu",
      body: { title: "Something new" },
    });
    expect(await read("vi")).toMatchObject({ lang: "en", title: "Something new" });
  });

  it("needs a signed-in person, a title and a real body", async () => {
    expect((await t.call("POST", "/articles", { body: {} })).status).toBe(401);
    expect((await post("minhthu", "valid", { body: "too short" })).status).toBe(400);
    expect((await post("minhthu", "valid", { title: "Hi" })).status).toBe(400);
  });

  it("holds an invalid post: only the author and the admin see it, with the reasons", async () => {
    const r = await post("giabao", "invalid");
    expect(r.json).toMatchObject({
      status: "pending_review",
      check: { verdict: "invalid", reasons: ["because invalid"] },
    });
    expect(await slugs()).not.toContain(r.json.slug);
    expect((await t.get(`/articles/${r.json.slug}`)).status).toBe(404);
    expect((await t.get(`/articles/${r.json.slug}`, "minhthu")).status).toBe(404);
    expect((await t.get(`/articles/${r.json.slug}`, "giabao")).json.check.verdict).toBe("invalid");
    expect(await slugs("/articles/waiting", "giabao")).toEqual([r.json.slug]);

    expect((await t.get("/admin/articles", "giabao")).status).toBe(403);
    const [queued] = (await t.get("/admin/articles", "admin")).json.items;
    expect(queued).toMatchObject({ slug: r.json.slug, flags: ["llm:invalid"] });
    const ok = await t.call("POST", `/admin/articles/${r.json.id}/action`, {
      as: "admin",
      body: { action: "approve", note: "fine" },
    });
    expect(ok.json.status).toBe("published");
    expect(await slugs()).toContain(r.json.slug);
    const [n] = (await t.get("/notifications", "giabao")).json.items;
    expect(n).toMatchObject({
      type: "moderation",
      data: { status: "published", article: { slug: r.json.slug } },
    });
  });

  it("holds a post the LLM could not read, and the job settles it later", async () => {
    const good = await post("minhthu", "down");
    const bad = await post("minhthu", "down");
    expect(good.json).toMatchObject({ status: "pending_review", check: { verdict: "error" } });
    const job = () => t.call("POST", "/internal/cron/recheck-articles");
    const row = async (id: string) =>
      (await t.db.select().from(s.articles).where(eq(s.articles.id, id)))[0]!;

    // Too soon, then out of allowance: nothing moves.
    llm = "valid";
    expect((await job()).json.processed).toBe(0);
    t.advance(3_600_000);
    llm = "quota";
    expect((await job()).json).toMatchObject({ processed: 0, details: { failed: 1 } });

    // An edit that is still unread keeps waiting with the rest.
    await t.db.update(s.articles).set({ checkedAt: t.now() }).where(eq(s.articles.id, bad.json.id));
    llm = "valid";
    expect((await job()).json.details).toMatchObject({ published: 1, held: 0 });
    expect(await row(good.json.id)).toMatchObject({ status: "published", moderationFlags: [] });

    t.advance(3_600_000);
    llm = "invalid";
    expect((await job()).json.details).toMatchObject({ published: 0, held: 1 });
    expect(await row(bad.json.id)).toMatchObject({
      status: "pending_review",
      moderationFlags: ["llm:invalid"],
    });
    t.advance(3_600_000);
    expect((await job()).json.processed).toBe(0);
  });

  it("reads an edit again, and lets only the author edit or delete", async () => {
    const r = await post("tuankiet");
    const patch = (as: string) =>
      t.call("PATCH", `/articles/${r.json.id}`, { as, body: { title: "Buy my course now" } });
    expect((await patch("minhthu")).status).toBe(403);
    llm = "invalid";
    expect((await patch("tuankiet")).json.status).toBe("pending_review");
    expect(await slugs()).not.toContain(r.json.slug);
    llm = "valid";
    expect((await patch("tuankiet")).json.status).toBe("published");

    expect((await t.call("DELETE", `/articles/${r.json.id}`, { as: "minhthu" })).status).toBe(403);
    expect((await t.call("DELETE", `/articles/${r.json.id}`, { as: "tuankiet" })).status).toBe(204);
    expect((await t.get(`/articles/${r.json.slug}`, "tuankiet")).status).toBe(404);
  });

  it("hides a post after three reports; the author cannot edit it back", async () => {
    const r = await post("lananh");
    const report = (as: string) =>
      t.call("POST", `/articles/${r.json.id}/report`, { as, body: { reason: "spam" } });
    expect((await report("lananh")).status).toBe(400);
    expect((await report("minhthu")).status).toBe(201);
    expect((await report("minhthu")).status).toBe(409);
    expect((await t.get("/admin/articles?queue=reported", "admin")).json.items[0]).toMatchObject({
      slug: r.json.slug,
      reports: [{ reason: "spam", reporter: { handle: "minhthu" } }],
    });
    await report("giabao");
    await report("tuankiet");
    expect(await slugs()).not.toContain(r.json.slug);
    const edit = await t.call("PATCH", `/articles/${r.json.id}`, {
      as: "lananh",
      body: { title: "Another title" },
    });
    expect(edit.status).toBe(403);
    const restore = await t.call("POST", `/admin/articles/${r.json.id}/action`, {
      as: "admin",
      body: { action: "restore", note: "" },
    });
    expect(restore.json.status).toBe("published");
  });

  it("pages newest first and slows down a flood", async () => {
    const all = await slugs();
    const first = await t.get("/articles?limit=2");
    const next = await t.get(`/articles?limit=60&cursor=${first.json.nextCursor}`);
    expect([...first.json.items, ...next.json.items].map((i) => i.slug)).toEqual(all);
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await post("trongtin", "invalid")).status;
    expect(last).toBe(429);
  });
});
