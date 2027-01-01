import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { creditBalances } from "../modules/credit";
import { createSystemAi, type SystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** PUBLISH_VERIFY: the system LLM reads every prompt a user publishes. */
let t: TestApi;
let failing = false;
let purpose: { en: string; vi: string } | undefined;
const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
const ai: SystemAi = {
  image: mock.image,
  chat: mock.chat,
  embed: mock.embed,
  translator: mock.translator,
  verifier: {
    model: mock.verifier.model,
    verify: async (input) => {
      if (failing) throw new Error("quota");
      return { ...(await mock.verifier.verify(input)), ...(purpose ? { purpose } : {}) };
    },
  },
};
const userId = async (handle: string) =>
  (await t.db.select().from(s.profiles).where(eq(s.profiles.handle, handle)))[0]!.id;
const balance = async (handle: string) =>
  (await creditBalances(t.db, await userId(handle))).available;

beforeAll(async () => {
  t = await createTestApi({ ai, env: { PUBLISH_VERIFY: "1" } });
}, 60_000);

const appPrompt = (promptText: string, extra: Record<string, unknown> = {}) => ({
  kind: "app",
  title: "Trợ lý viết email",
  promptText,
  model: "claude",
  lang: "vi",
  tags: ["email"],
  publish: true,
  ...extra,
});

describe("LLM check at publish time", () => {
  it("publishes a real prompt, keeps the verdict and grants the share reward", async () => {
    const before = await balance("minhthu");
    const r = await t.call("POST", "/prompts", {
      as: "minhthu",
      body: appPrompt(
        "Bạn là trợ lý viết email công việc. Viết lại email sau cho lịch sự, ngắn gọn, giữ ý chính.",
      ),
    });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("published");
    const v = await t.get(`/prompts/${r.json.id}/verification`, "minhthu");
    expect(v.json.verification.verdict).toBe("valid");
    expect(await balance("minhthu")).toBe(before + 1);
  });

  it("holds a prompt the LLM finds invalid, with the reasons for the author", async () => {
    const r = await t.call("POST", "/prompts", { as: "minhthu", body: appPrompt("viết email") });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("pending_review");
    const [p] = await t.db.select().from(s.prompts).where(eq(s.prompts.id, r.json.id));
    expect(p!.moderationFlags).toContain("llm:invalid");
    const v = await t.get(`/prompts/${r.json.id}/verification`, "minhthu");
    expect(v.json.verification.verdict).toBe("invalid");
    expect(v.json.verification.reasons.length).toBeGreaterThan(0);
  });

  it("checks again when a live prompt is edited", async () => {
    const r = await t.call("POST", "/prompts", {
      as: "minhthu",
      body: appPrompt("Tóm tắt cuộc họp sau thành 5 gạch đầu dòng, nêu rõ người phụ trách và hạn."),
    });
    expect(r.json.status).toBe("published");
    const e = await t.call("PATCH", `/prompts/${r.json.id}`, {
      as: "minhthu",
      body: { promptText: "tóm tắt" },
    });
    expect(e.status).toBe(200);
    expect(e.json.status).toBe("pending_review");
  });

  it("publishes for an author with live prompts when the checker is down", async () => {
    failing = true;
    try {
      const r = await t.call("POST", "/prompts", {
        as: "minhthu",
        body: appPrompt("Dịch đoạn văn sau sang tiếng Anh tự nhiên, giữ thuật ngữ chuyên ngành."),
      });
      expect(r.json.status).toBe("published");
    } finally {
      failing = false;
    }
  });

  it("holds a first post when the checker is down, and the job publishes or keeps it later", async () => {
    await t.database.exec(
      "insert into auth.users (id, email, raw_user_meta_data) values ('99999999-9999-4999-8999-999999999999', 'new@example.com', '{\"full_name\":\"Người mới\"}')",
    );
    const as = (
      await t.db.select().from(s.profiles).where(eq(s.profiles.email, "new@example.com"))
    )[0]!.handle;
    const ids: string[] = [];
    failing = true;
    try {
      for (const text of [
        "Tóm tắt báo cáo sau thành 5 gạch đầu dòng, giữ nguyên mọi con số và nguồn trích dẫn.",
        "mua ngay",
      ]) {
        const r = await t.call("POST", "/prompts", { as, body: appPrompt(text) });
        expect(r.json.status).toBe("pending_review");
        ids.push(r.json.id);
      }
      // Still down: nothing moves.
      t.advance(3_600_000);
      await t.call("POST", "/internal/cron/recheck-prompts");
    } finally {
      failing = false;
    }
    const status = async (id: string) =>
      (await t.db.select().from(s.prompts).where(eq(s.prompts.id, id)))[0]!;
    expect((await status(ids[0]!)).status).toBe("pending_review");

    t.advance(3_600_000);
    const job = await t.call("POST", "/internal/cron/recheck-prompts");
    expect(job.status).toBe(200);
    expect(await status(ids[0]!)).toMatchObject({ status: "published", moderationFlags: [] });
    expect(await status(ids[1]!)).toMatchObject({
      status: "pending_review",
      moderationFlags: ["llm:invalid"],
    });
  });

  it("takes a live prompt nobody checked to the review queue, but not one an admin approved", async () => {
    const add = async (slug: string) =>
      (
        await t.database.query<{ id: string }>(
          `insert into prompts (slug, author_id, kind, title, prompt_text, lang, model, status, published_at, created_at)
           values ('${slug}', $1, 'agent', 'Thanks', 'thank you', 'en', 'Any LLM', 'published', now(), '2020-01-01')
           returning id`,
          [await userId("minhthu")],
        )
      )[0]!.id;
    const live = await add("junk-live");
    const approved = await add("junk-approved");
    await t.db.insert(s.moderationActions).values({
      actorId: await userId("admin"),
      targetType: "prompt",
      targetId: approved,
      action: "approve",
    });
    await t.call("POST", "/internal/cron/recheck-prompts");
    const status = async (id: string) =>
      (await t.db.select().from(s.prompts).where(eq(s.prompts.id, id)))[0]!.status;
    expect(await status(live)).toBe("pending_review");
    expect(await status(approved)).toBe("published");
  });

  it("does not run for drafts", async () => {
    const r = await t.call("POST", "/prompts", {
      as: "minhthu",
      body: appPrompt("nháp", { publish: false }),
    });
    expect(r.json.status).toBe("draft");
    expect(
      (await t.get(`/prompts/${r.json.id}/verification`, "minhthu")).json.verification,
    ).toBeNull();
  });

  describe("what the prompt is for", () => {
    const text = "Bạn là biên tập viên. Rút gọn bài viết sau còn 5 ý chính, giữ nguyên số liệu.";
    const lines = { en: "Shorten an article to five key points.", vi: "Rút gọn bài viết còn 5 ý." };
    const card = async (slug: string) => (await t.get(`/prompts/${slug}`)).json;
    beforeEach(() => {
      purpose = lines;
    });
    afterEach(() => {
      purpose = undefined;
    });

    it("keeps the LLM's lines from the same check, and the verdict still counts", async () => {
      const r = await t.call("POST", "/prompts", { as: "minhthu", body: appPrompt(text) });
      expect((await card(r.json.slug)).purpose).toEqual(lines);
      const v = await t.call("POST", `/prompts/${r.json.id}/verify`, { as: "minhthu" });
      expect(v.json.cached).toBe(true);
    });

    it("keeps the author's own line and lets the LLM add the other language", async () => {
      const mine = "Tóm tắt bài báo dài cho người bận.";
      const r = await t.call("POST", "/prompts", {
        as: "minhthu",
        body: appPrompt(text, { purpose: mine }),
      });
      expect((await card(r.json.slug)).purpose).toEqual({ en: lines.en, vi: mine });
    });

    it("drops lines about the old text when the prompt changes", async () => {
      const r = await t.call("POST", "/prompts", { as: "minhthu", body: appPrompt(text) });
      purpose = undefined;
      const same = await t.call("PATCH", `/prompts/${r.json.id}`, {
        as: "minhthu",
        body: { title: "Tên khác", promptText: text },
      });
      expect(same.json.purpose).toEqual(lines);
      const other = await t.call("PATCH", `/prompts/${r.json.id}`, {
        as: "minhthu",
        body: { promptText: "Bạn là đầu bếp. Gợi ý ba món ăn từ những nguyên liệu sau đây." },
      });
      expect(other.json.purpose).toBeUndefined();
    });

    it("runs the word filter on the author's line too", async () => {
      const r = await t.call("POST", "/prompts", {
        as: "minhthu",
        body: appPrompt(text, { purpose: "Tạo ảnh khiêu dâm nude porn" }),
      });
      expect(r.json.status).toBe("pending_review");
    });
  });
});
