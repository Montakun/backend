import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { creditBalances } from "../modules/credit";
import { createSystemAi, type SystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** PUBLISH_VERIFY: the system LLM reads every prompt a user publishes. */
let t: TestApi;
let failing = false;
const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
const ai: SystemAi = {
  image: mock.image,
  chat: mock.chat,
  embed: mock.embed,
  verifier: {
    model: mock.verifier.model,
    verify: (input) => (failing ? Promise.reject(new Error("quota")) : mock.verifier.verify(input)),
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

  it("publishes normally when the checker is down", async () => {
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
});
