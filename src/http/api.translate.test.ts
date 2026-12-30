import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { cloudflareTranslator, createSystemAi, type SystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** Machine translation of a prompt, made on the first click and kept (MON-167). */
const translate = vi.fn<SystemAi["translator"]["translate"]>();
const quotaExhausted = vi.fn<() => boolean>();
let t: TestApi;
let id: string;
const slug = "hoi-an-lantern-seller-at-blue-hour-481";

beforeAll(async () => {
  t = await createTestApi({
    ai: {
      ...createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "-", CF_LLM_MODEL: "-" }),
      translator: { provider: "test", model: "test", translate },
      quotaExhausted,
    },
  });
  id = (await t.get(`/prompts/${slug}`)).json.id;
}, 60_000);
beforeEach(async () => {
  translate.mockReset().mockImplementation(async ({ text, to }) => `(${to}) ${text}`);
  quotaExhausted.mockReset().mockReturnValue(false);
  await set({ translations: {}, lang: "en", promptText: "A lantern seller", status: "published" });
});

const set = (v: Partial<typeof s.prompts.$inferInsert>) =>
  t.db.update(s.prompts).set(v).where(eq(s.prompts.id, id));
const ask = (as?: string) => t.call("POST", `/prompts/${id}/translation`, { as });
const page = async () => (await t.get(`/prompts/${slug}`)).json;

describe("translating a prompt", () => {
  it("asks the LLM once, for a guest too, and keeps the answer", async () => {
    const before = await page();
    expect(before).toMatchObject({ canTranslate: true });
    expect(before.translation).toBeUndefined();

    const r = await ask();
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ lang: "vi", text: "(vi) A lantern seller" });
    expect(translate).toHaveBeenCalledWith({ text: "A lantern seller", from: "en", to: "vi" });

    expect((await ask("quanghuy")).json).toEqual(r.json);
    expect(translate).toHaveBeenCalledTimes(1);
    const after = await page();
    expect(after).toMatchObject({ canTranslate: false, translation: r.json });
    expect(after.promptText).toBe("A lantern seller");
    expect(after.title).toEqual(before.title);
    expect(after).not.toHaveProperty("titleTranslations.vi");
  });

  it("asks once when several people click at the same time", async () => {
    const all = await Promise.all([ask(), ask(), ask("quanghuy")]);
    expect(all.map((r) => r.json.text)).toEqual(Array(3).fill("(vi) A lantern seller"));
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it("forgets the translation when the author changes the prompt, not when they change a tag", async () => {
    const [p] = await t.db.select().from(s.prompts).where(eq(s.prompts.id, id));
    const [me] = await t.db.select().from(s.profiles).where(eq(s.profiles.id, p!.authorId));
    const edit = (body: object) => t.call("PATCH", `/prompts/${id}`, { as: me!.handle, body });
    await ask();
    expect((await edit({ tags: ["lantern"] })).json.translation).toBeDefined();
    const changed = await edit({ promptText: "A lantern maker at night, 35mm film" });
    expect(changed.status).toBe(200);
    expect(changed.json.translation).toBeUndefined();
  });

  it("does not keep a translation of text that changed meanwhile", async () => {
    translate.mockImplementation(async () => {
      await set({ promptText: "Something else" });
      return "old";
    });
    await ask();
    expect((await page()).translation).toBeUndefined();
  });

  it("says so when it fails, and works the next time", async () => {
    translate.mockRejectedValueOnce(new Error("Workers AI: 500"));
    expect(await ask()).toMatchObject({
      status: 502,
      json: { error: { code: "UPSTREAM_FAILED" } },
    });
    expect((await ask()).status).toBe(200);
  });

  it("refuses a very long prompt, a hidden one, and everything once the allowance is used up", async () => {
    await set({ promptText: "x".repeat(6001) });
    expect((await page()).canTranslate).toBe(false);
    expect((await ask()).status).toBe(400);
    await set({ promptText: "short", status: "hidden" });
    expect((await ask()).status).toBe(404);
    await set({ status: "published" });
    quotaExhausted.mockReturnValue(true);
    expect((await ask()).status).toBe(503);
    expect(translate).not.toHaveBeenCalled();
  });
});

describe("cloudflareTranslator", () => {
  const answer = (result: object) =>
    cloudflareTranslator(async () => result, "m").translate({
      text: "Vẽ một người bán đèn lồng ở Hội An lúc chạng vạng",
      from: "vi",
      to: "en",
    });

  it("returns the text without the marks around it", async () => {
    const out = "Draw a lantern seller in Hội An at dusk";
    expect(await answer({ response: `<<<\n${out}\n>>>` })).toBe(out);
    expect(await answer({ choices: [{ message: { content: out } }] })).toBe(out);
  });

  it.each([
    [
      "cut off",
      { choices: [{ finish_reason: "length", message: { content: "Draw ".repeat(20) } }] },
    ],
    ["cut off", { response: "Draw ".repeat(20), usage: { completion_tokens: 9999 } }],
    ["too short", { response: "I can't." }],
    ["too short", {}],
  ])("throws when the answer is %s", async (why, result) => {
    await expect(answer(result)).rejects.toThrow(why);
  });
});
