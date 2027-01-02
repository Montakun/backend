import { eq, type SQL } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import {
  askedKind,
  finishAnswer,
  indexEmbeddings,
  parseAnswer,
  parseClarify,
  questionKey,
  words,
} from "../modules/ask";
import { creditBalances } from "../modules/credit";
import { saveSettings } from "../modules/settings";
import { createSystemAi, type SystemAi } from "../modules/tryrun";
import { createTestApi, TEST_NOW, type TestApi } from "../test/api";
import type { AppDeps } from "./types";

/** The assistant (2026-12-20): hybrid search + skill graph, 10 free answers, then ask before Credit. */
let t: TestApi;
let failing = false;
/** The mock asks back when the prompt allows it. */
let vague = false;
const systems: string[] = [];
/** The mock's next answer instead of the usual one. */
let says: string | null = null;
const asked: string[] = [];
const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
const ai: SystemAi = {
  ...mock,
  chat: {
    provider: "mock",
    model: "mock-chat",
    async reply(input) {
      asked.push(input.text);
      systems.push(input.system);
      if (failing) throw new Error("down");
      if (vague && input.system.includes('{"ask":'))
        return JSON.stringify({ ask: "File or outline?", options: ["A file", "An outline"] });
      if (says) return says;
      return JSON.stringify({
        answer: "Start from [P1] and pair it with [S1]. [P9] does not exist.",
        prompts: [1, 9],
        skills: [1],
      });
    },
  },
};
const userId = async (handle: string) =>
  (await t.db.select().from(s.profiles).where(eq(s.profiles.handle, handle)))[0]!.id;
const balance = async (handle: string) =>
  (await creditBalances(t.db, await userId(handle))).available;
async function setBalance(handle: string, target: number) {
  const id = await userId(handle);
  const now = await balance(handle);
  if (now === target) return;
  await t.db.insert(s.creditLedger).values({
    userId: id,
    amount: target - now,
    type: "reward",
    status: "available",
    idempotencyKey: `test-set:${handle}:${Math.random()}`,
  });
}

beforeAll(async () => {
  t = await createTestApi({ ai });
}, 60_000);

describe("ask · retrieval", () => {
  it("folds words, drops filler and spots the kind asked for", () => {
    expect(words("Tôi muốn tạo video drone ruộng bậc thang")).toEqual([
      "video",
      "drone",
      "ruong",
      "bac",
      "thang",
    ]);
    expect(askedKind("Gợi ý prompt video TikTok")).toBe("video");
    expect(askedKind("a poster for a music festival")).toBe("image");
    expect(askedKind("something nice")).toBeNull();
  });

  it("keeps every word and number in the cache key", () => {
    expect(questionKey("Video cafe dài 5 giây?")).toBe("video cafe dai 5 giay");
    expect(questionKey("video cafe dài 5 giây")).not.toBe(questionKey("video cafe dài 8 giây"));
  });

  it("indexes embeddings with the cron job, only once per text", async () => {
    const first = await t.call("POST", "/internal/cron/embed");
    expect(first.status).toBe(200);
    expect(first.json.processed).toBeGreaterThan(5);
    const rows = await t.db.select().from(s.embeddings);
    expect(rows.every((r) => r.model === "mock-embed" && r.dims === 128)).toBe(true);
    expect(new Set(rows.map((r) => r.subject))).toEqual(new Set(["prompt", "skill"]));
    const again = await t.call("POST", "/internal/cron/embed");
    expect(again.json.processed).toBe(0);
  });

  it("reads no text again once everything is indexed, tags, accents and long texts included", async () => {
    const [p] = await t.db
      .select()
      .from(s.prompts)
      .where(eq(s.prompts.status, "published"))
      .limit(1);
    await t.db
      .update(s.prompts)
      .set({ title: "Phở bò\\n 'đặc biệt'", promptText: "Nước dùng trong. ".repeat(300) })
      .where(eq(s.prompts.id, p!.id));
    let rows = 0;
    const execute = async (q: SQL) => {
      const r = await t.db.execute(q);
      rows += (r as unknown as { rows: unknown[] }).rows.length;
      return r;
    };
    const db = new Proxy(t.db, {
      get: (o, k) => (k === "execute" ? execute : Reflect.get(o, k, o)),
    });
    const deps = { db, ai, now: () => TEST_NOW } as AppDeps;
    expect((await indexEmbeddings(deps)).processed).toBe(1);
    expect(rows).toBe(1);
    rows = 0;
    expect((await indexEmbeddings(deps)).processed).toBe(0);
    expect(rows).toBe(0);
    await t.db
      .update(s.prompts)
      .set({ title: p!.title, promptText: p!.promptText })
      .where(eq(s.prompts.id, p!.id));
    await indexEmbeddings(deps);
  });

  it("works through everything that is waiting, not only the first batch", async () => {
    const all = await t.db.select().from(s.embeddings);
    await t.db.delete(s.embeddings);
    const deps = { db: t.db, ai, now: () => TEST_NOW } as AppDeps;
    const one = await indexEmbeddings(deps, { batch: 2, budgetMs: 0 });
    expect(one.processed).toBe(2);
    const rest = await indexEmbeddings(deps, { batch: 2 });
    expect(rest.processed).toBe(all.length - 2);
    expect(await t.db.select().from(s.embeddings)).toHaveLength(all.length);
  });

  it("gives guests the search results without an AI answer", async () => {
    const r = await t.call("POST", "/ask", {
      body: { question: "lantern portrait at night in Hội An" },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mode: "search", reason: "guest", answer: null, charged: 0 });
    expect(r.json.prompts[0].title).toMatch(/lantern/i);
    expect(asked).toHaveLength(0);
  });

  it("finds a prompt by meaning in another language through the vectors", async () => {
    const r = await t.call("POST", "/ask", { body: { question: "ruộng bậc thang drone" } });
    expect(r.json.prompts.map((p: { title: string }) => p.title).join(" | ")).toMatch(
      /Mù Cang Chải|terrace/i,
    );
  });
});

describe("ask · answers and Credit", () => {
  it("answers a signed-in person, keeps only real citations and counts the free answer", async () => {
    const before = await t.call("GET", "/ask/usage", { as: "lananh" });
    expect(before.json).toMatchObject({ signedIn: true, freeDaily: 10, cost: 1, usedToday: 0 });

    const r = await t.call("POST", "/ask", {
      as: "lananh",
      body: { question: "poster for a music festival in Đà Lạt" },
    });
    expect(r.status).toBe(200);
    expect(r.json.mode).toBe("answer");
    expect(r.json.answer).toContain("[P1]");
    expect(r.json.answer).not.toContain("[P9]");
    expect(r.json.usage.usedToday).toBe(1);
    expect(r.json.charged).toBe(0);
    expect(asked.at(-1)).toContain("[P1]");
    expect(asked.at(-1)).toContain("<<<poster for a music festival in Đà Lạt>>>");
  });

  it("reuses the same question's answer for a day without counting it", async () => {
    const calls = asked.length;
    const r = await t.call("POST", "/ask", {
      as: "minhthu",
      body: { question: "Poster for a music festival in ĐÀ LẠT?" },
    });
    expect(r.json).toMatchObject({ mode: "answer", cached: true, charged: 0 });
    expect(r.json.usage.usedToday).toBe(0);
    expect(asked.length).toBe(calls);
  });

  it("does not show a prompt again that was taken down after it was answered with", async () => {
    const question = "drone video over rice terraces at dawn";
    const first = await t.call("POST", "/ask", { as: "khanhvy", body: { question } });
    const shown = first.json.prompts[0] as { id: string };
    const set = (status: "hidden" | "published") =>
      t.db.update(s.prompts).set({ status }).where(eq(s.prompts.id, shown.id));
    await set("hidden");
    const calls = asked.length;
    const again = await t.call("POST", "/ask", { as: "vanloc", body: { question } });
    await set("published");
    expect(again.json.prompts.map((p: { id: string }) => p.id)).not.toContain(shown.id);
    // Its numbers would point at the wrong prompts, so the model is asked anew.
    expect(again.json.cached).toBeUndefined();
    expect(asked.length).toBe(calls + 1);
  });

  it("does not reuse an answer for a question that differs only by a number", async () => {
    const calls = asked.length;
    const a = await t.call("POST", "/ask", {
      as: "minhthu",
      body: { question: "video cafe dài 5 giây" },
    });
    const b = await t.call("POST", "/ask", {
      as: "minhthu",
      body: { question: "video cafe dài 8 giây" },
    });
    expect(a.json.cached).toBeUndefined();
    expect(b.json.cached).toBeUndefined();
    expect(asked.length).toBe(calls + 2);
  });

  it("asks before charging once the free answers are used, then charges 1 Credit on yes", async () => {
    await saveSettings(t.db, { ask_free_daily: 1 });
    await setBalance("lananh", 2);
    const no = await t.call("POST", "/ask", {
      as: "lananh",
      body: { question: "cinematic lantern portrait" },
    });
    expect(no.status).toBe(402);
    expect(no.json.error.code).toBe("ASK_LIMIT");
    expect(no.json.error.details).toMatchObject({
      freeDaily: 1,
      usedToday: 1,
      cost: 1,
      available: 2,
    });
    expect(await balance("lananh")).toBe(2);

    const yes = await t.call("POST", "/ask", {
      as: "lananh",
      body: { question: "cinematic lantern portrait", useCredit: true },
    });
    expect(yes.status).toBe(200);
    expect(yes.json).toMatchObject({ mode: "answer", charged: 1 });
    expect(await balance("lananh")).toBe(1);
    // A paid answer does not use up a free one.
    expect(yes.json.usage.usedToday).toBe(1);
  });

  it("gives the Credit back when the model fails, and still shows the results", async () => {
    failing = true;
    const r = await t.call("POST", "/ask", {
      as: "lananh",
      body: { question: "drone video over rice terraces", useCredit: true },
    });
    failing = false;
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mode: "search", reason: "model_failed", refunded: true });
    expect(r.json.prompts.length).toBeGreaterThan(0);
    expect(await balance("lananh")).toBe(1);
  });

  it("refuses a paid answer without enough Credit", async () => {
    await setBalance("lananh", 0);
    const r = await t.call("POST", "/ask", {
      as: "lananh",
      body: { question: "kodak film colours landscape", useCredit: true },
    });
    expect(r.status).toBe(402);
    expect(r.json.error.code).toBe("INSUFFICIENT_CREDIT");
    await saveSettings(t.db, { ask_free_daily: 10 });
  });
});

describe("ask · one question back for a vague description", () => {
  const question = "something for work";
  const clarified = { asked: "File or outline?", reply: "An outline" };
  const usedToday = async (as: string) =>
    (await t.call("GET", "/ask/usage", { as })).json.usedToday as number;

  it("asks back without counting it, then answers the reply and counts that", async () => {
    vague = true;
    const before = await usedToday("quanghuy");
    const back = await t.call("POST", "/ask", {
      as: "quanghuy",
      body: { question, canClarify: true },
    });
    expect(back.status).toBe(200);
    expect(back.json).toMatchObject({
      mode: "clarify",
      answer: null,
      clarify: { question: "File or outline?", options: ["A file", "An outline"] },
      prompts: [],
      charged: 0,
    });
    expect(back.json.usage.usedToday).toBe(before);

    const r = await t.call("POST", "/ask", {
      as: "quanghuy",
      body: { question, canClarify: true, clarified },
    });
    expect(r.json.mode).toBe("answer");
    expect(r.json.usage.usedToday).toBe(before + 1);
    expect(systems.at(-1)).not.toContain('{"ask":');
    expect(asked.at(-1)).toContain("They replied:\n<<<An outline>>>");
  });

  it("answers at once when the question back is skipped, and still asks the next person", async () => {
    const skip = await t.call("POST", "/ask", {
      as: "quanghuy",
      body: { question, canClarify: true, clarified: { asked: "File or outline?" } },
    });
    expect(skip.json.mode).toBe("answer");
    expect(skip.json.cached).toBeUndefined();
    const next = await t.call("POST", "/ask", {
      as: "minhthu",
      body: { question, canClarify: true },
    });
    expect(next.json.mode).toBe("clarify");
  });

  it("never asks back a client that cannot show it", async () => {
    const r = await t.call("POST", "/ask", { as: "minhthu", body: { question: "anything nice" } });
    expect(r.json.mode).toBe("answer");
  });

  it("may also ask where the data is before recommending an automation", async () => {
    const body = { question: "every morning tell me which orders are late", canClarify: true };
    await t.call("POST", "/ask", { as: "lananh", body });
    expect(systems.at(-1)).toContain("ask where the data is now");
    const where = { asked: "Where is your order list now?", reply: "Google Sheets" };
    const r = await t.call("POST", "/ask", { as: "lananh", body: { ...body, clarified: where } });
    expect(r.json.mode).toBe("answer");
    expect(asked.at(-1)).toContain("They replied:\n<<<Google Sheets>>>");
  });

  it("tells the model which sources need an API key", async () => {
    await t.db.update(s.prompts).set({ needs: "key" });
    await t.call("POST", "/ask", { as: "lananh", body: { question: "sunset over the harbour" } });
    expect(asked.at(-1)).toMatch(/\[P1\].* · needs an API key\n/);
    await t.db.update(s.prompts).set({ needs: null });
  });

  it("gives the Credit back for the question and charges only the answer", async () => {
    await saveSettings(t.db, { ask_free_daily: 0 });
    await setBalance("quanghuy", 2);
    const body = { question: "help with my job", canClarify: true, useCredit: true };
    const back = await t.call("POST", "/ask", { as: "quanghuy", body });
    expect(back.json).toMatchObject({ mode: "clarify", charged: 0 });
    expect(await balance("quanghuy")).toBe(2);
    const r = await t.call("POST", "/ask", { as: "quanghuy", body: { ...body, clarified } });
    expect(r.json).toMatchObject({ mode: "answer", charged: 1 });
    expect(await balance("quanghuy")).toBe(1);
    await saveSettings(t.db, { ask_free_daily: 10 });
  });

  it("stops asking back after ten a day", async () => {
    const minhthu = await userId("minhthu");
    await t.db.insert(s.askMessages).values(
      Array.from({ length: 10 }, () => ({
        userId: minhthu,
        question: "x",
        questionHash: "x",
        lang: "en",
        mode: "clarify" as const,
        createdAt: TEST_NOW,
      })),
    );
    const r = await t.call("POST", "/ask", {
      as: "minhthu",
      body: { question: "whatever is good", canClarify: true },
    });
    expect(r.json.mode).toBe("answer");
    vague = false;
  });

  it("reads the question back and ignores it when there is an answer too", () => {
    expect(parseClarify('{"ask":"File?","options":["Yes","Yes","No",3]}')).toEqual({
      question: "File?",
      options: ["Yes", "No"],
    });
    expect(parseClarify('{"ask":"File?","answer":"Use [P1]"}')).toBeNull();
    expect(parseClarify("Which file?")).toBeNull();
  });
});

describe("ask · an answer the model left unfinished", () => {
  const question = "logo for a bakery";
  const ask = () => t.call("POST", "/ask", { as: "quanghuy", body: { question } });

  it("is a failed answer when nothing was recommended, and does not count", async () => {
    says = JSON.stringify({ answer: "Use these sources:", prompts: [], skills: [] });
    const before = (await t.call("GET", "/ask/usage", { as: "quanghuy" })).json.usedToday;
    const r = await ask();
    expect(r.json).toMatchObject({ mode: "search", reason: "model_failed" });
    expect(r.json.usage.usedToday).toBe(before);
  });

  it("gets a line for each recommended source", async () => {
    says = JSON.stringify({ answer: "Use these sources:", prompts: [2, 1], skills: [] });
    const r = await ask();
    says = null;
    expect(r.json.mode).toBe("answer");
    expect(r.json.answer).toMatch(/^Use these sources:\n\[P1\]: .+\n\[P2\]: .+$/);
  });

  it("is not reused from the day's cache", async () => {
    await t.db
      .update(s.askMessages)
      .set({ answer: "Use these sources:" })
      .where(eq(s.askMessages.question, question));
    const r = await ask();
    expect(r.json.cached).toBeUndefined();
    expect(r.json.answer).toContain("Start from [P1]");
  });

  it("leaves finished answers alone and skips what is already mentioned", () => {
    const picks = [
      { cite: "[P1]", name: "One", purpose: { vi: "Làm logo." } },
      { cite: "[S1]", name: "Two" },
    ];
    expect(finishAnswer("Use [P1].", picks, "vi")).toBe("Use [P1].");
    expect(finishAnswer("Dùng:", picks, "vi")).toBe("Dùng:\n[P1]: Làm logo.\n[S1]: Two");
    expect(finishAnswer("Use [P1] with:", picks, "en")).toBe("Use [P1] with:\n[S1]: Two");
  });
});

describe("ask · parseAnswer", () => {
  it("reads JSON or plain text and drops citations out of range", () => {
    expect(
      parseAnswer('{"answer":"Use [P2] and [S3]","prompts":[2,7],"skills":[3]}', 2, 1),
    ).toEqual({
      answer: "Use [P2] and",
      prompts: [2],
      skills: [],
    });
    expect(parseAnswer("Plain [P1] text", 1, 0).answer).toBe("Plain [P1] text");
  });
});
