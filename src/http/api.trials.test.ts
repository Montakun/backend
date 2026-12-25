import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { createSystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** "Last tried: date, model" and the "still works / outdated" reports (2026-12-24). */
let t: TestApi;
const promptOf = async (kind: "image" | "video" | "app") =>
  (
    await t.db
      .select()
      .from(s.prompts)
      .where(and(eq(s.prompts.kind, kind), eq(s.prompts.status, "published")))
      .limit(1)
  )[0]!;
const trials = async (slug: string, as?: string) =>
  (await t.call("GET", `/prompts/${slug}`, { as })).json.trials;

beforeAll(async () => {
  const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
  t = await createTestApi({
    ai: {
      ...mock,
      image: { ...mock.image, provider: "test", model: "flux-test" },
      chat: {
        provider: "test",
        model: "chat-test",
        reply: async (input) => {
          if (input.text.includes("[fallback]")) input.answeredBy?.("backup-test");
          return mock.chat.reply(input);
        },
      },
    },
  });
}, 60_000);

async function chat(promptId: string, as: string, text: string) {
  const { json } = await t.call("POST", `/prompts/${promptId}/try-chat`, { as });
  const r = await t.call("POST", `/try-chats/${json.chat.id}/messages`, { as, body: { text } });
  expect(r.status).toBe(200);
}

describe("reports", () => {
  it("shows no date until somebody really tried the prompt", async () => {
    const p = await promptOf("video");
    expect(await trials(p.slug)).toEqual({ works: 0, outdated: 0 });
  });

  it("keeps one report per person, newest first, and can take it back", async () => {
    const p = await promptOf("video");
    const report = (as: string, verdict: string, model: string) =>
      t.call("POST", `/prompts/${p.id}/trial`, { as, body: { verdict, model } });

    expect((await report("lananh", "works", "Kling 2.1")).json).toMatchObject({
      works: 1,
      outdated: 0,
      lastTried: { model: "Kling 2.1", source: "member", verdict: "works" },
      mine: { verdict: "works" },
    });
    t.advance(60_000);
    await report("quanghuy", "outdated", "Kling 3");
    expect(await trials(p.slug)).toMatchObject({
      works: 1,
      outdated: 1,
      lastTried: { model: "Kling 3", verdict: "outdated", at: t.now().toISOString() },
    });
    expect((await trials(p.slug)).mine).toBeUndefined();

    t.advance(60_000);
    await report("lananh", "outdated", "Kling 3");
    expect(await trials(p.slug, "lananh")).toMatchObject({ works: 0, outdated: 2 });

    const back = await t.call("DELETE", `/prompts/${p.id}/trial`, { as: "lananh" });
    expect(back.json).toMatchObject({ works: 0, outdated: 1 });
    expect(back.json.mine).toBeUndefined();
  });

  it("needs an account, a public prompt and something that looks like a model name", async () => {
    const p = await promptOf("video");
    const body = { verdict: "works", model: "Kling" };
    expect((await t.call("POST", `/prompts/${p.id}/trial`, { body })).status).toBe(401);
    const nowhere = "00000000-0000-4000-8000-000000000000";
    const as = "lananh";
    expect((await t.call("POST", `/prompts/${nowhere}/trial`, { as, body })).status).toBe(404);
    for (const model of ["", "https://spam.example", "www.spam.example", "<b>x</b>", "fuck you"]) {
      const r = await t.call("POST", `/prompts/${p.id}/trial`, { as, body: { ...body, model } });
      expect(r.status, model).toBe(400);
    }
  });

  it("does not count banned accounts", async () => {
    const p = await promptOf("video");
    const before = await trials(p.slug);
    expect(before.outdated).toBe(1);
    const who = eq(s.profiles.handle, "quanghuy");
    await t.db.update(s.profiles).set({ status: "banned" }).where(who);
    expect(await trials(p.slug)).toEqual({ works: 0, outdated: 0 });
    await t.db.update(s.profiles).set({ status: "active" }).where(who);
  });
});

describe("runs on the site", () => {
  it("records an image prompt with the image model, only when that prompt was drawn", async () => {
    const p = await promptOf("image");
    await chat(p.id, "minhthu", "draw a cat instead");
    expect((await trials(p.slug)).lastTried).toBeUndefined();
    await chat(p.id, "minhthu", `${p.promptText}\nmake it night`);
    expect((await trials(p.slug)).lastTried).toEqual({
      at: t.now().toISOString(),
      model: "flux-test",
      source: "site",
    });
  });

  it("records an app prompt with the model that answered, also the fallback", async () => {
    const p = await promptOf("app");
    await chat(p.id, "minhthu", "hello");
    expect((await trials(p.slug)).lastTried).toMatchObject({ model: "chat-test", source: "site" });
    await chat(p.id, "minhthu", "hello [fallback]");
    expect((await trials(p.slug)).lastTried.model).toBe("backup-test");
  });

  it("never records a video prompt: the chat model makes no video", async () => {
    const p = await promptOf("video");
    const before = (await trials(p.slug)).lastTried;
    await chat(p.id, "minhthu", p.promptText);
    expect((await trials(p.slug)).lastTried).toEqual(before);
  });
});
