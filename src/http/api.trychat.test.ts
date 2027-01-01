import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { creditBalances } from "../modules/credit";
import { AiQuotaError, createSystemAi, parseChatReply } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** "Try it" as a chat (2026-12-18): 1 Credit opens a chat of try_chat_messages messages. */
let t: TestApi;
const checked: number[] = [];
const userId = async (handle: string) =>
  (await t.db.select().from(s.profiles).where(eq(s.profiles.handle, handle)))[0]!.id;
const promptOf = async (kind: "image" | "video" | "app") =>
  (
    await t.db
      .select()
      .from(s.prompts)
      .where(and(eq(s.prompts.kind, kind), eq(s.prompts.status, "published")))
      .limit(1)
  )[0]!;
async function setBalance(handle: string, target: number) {
  const id = await userId(handle);
  const { available } = await creditBalances(t.db, id);
  if (available === target) return;
  await t.db.insert(s.creditLedger).values({
    userId: id,
    amount: target - available,
    type: "reward",
    status: "available",
    idempotencyKey: `test-set:${handle}:${Math.random()}`,
  });
}
const balance = async (handle: string) =>
  (await creditBalances(t.db, await userId(handle))).available;
// 1×1 JPEG-ish bytes are enough: the mock model never decodes them.
const pic = Buffer.alloc(64, 7).toString("base64");

beforeAll(async () => {
  t = await createTestApi({
    ai: createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" }),
    imageCheck: async (bytes) => {
      checked.push(bytes.length);
      return bytes[0] === 9 ? ["nsfw_model:explicit:0.97"] : [];
    },
  });
}, 60_000);

describe("try-chat", () => {
  it("opens a chat for 1 Credit, and reopening does not charge again", async () => {
    const p = await promptOf("image");
    await setBalance("lananh", 2);
    const info = await t.call("GET", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({ available: true, cost: 1, messageLimit: 10, chat: null });

    const a = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(a.status).toBe(201);
    expect(a.json.charged).toBe(true);
    expect(a.json.chat.remaining).toBe(10);
    expect(await balance("lananh")).toBe(1);

    const b = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(b.json.charged).toBe(false);
    expect(b.json.chat.id).toBe(a.json.chat.id);
    expect(await balance("lananh")).toBe(1);
  });

  it("answers with text and, for image prompts, a picture; counts the message", async () => {
    const p = await promptOf("image");
    const { json } = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    const r = await t.call("POST", `/try-chats/${json.chat.id}/messages`, {
      as: "lananh",
      body: {
        text: "a red lantern at night",
        attachments: [
          { kind: "image", name: "me.jpg", frames: [{ mime: "image/jpeg", base64: pic }] },
        ],
      },
    });
    expect(r.status).toBe(200);
    expect(r.json.chat.remaining).toBe(9);
    const [mine, reply] = r.json.messages;
    expect(mine).toMatchObject({ role: "user", attachments: [{ kind: "image", frames: 1 }] });
    expect(reply.role).toBe("assistant");
    expect(reply.text).toContain("1 picture");
    expect(reply.imageUrl).toMatch(/^data:image\//);
    expect(checked.length).toBeGreaterThan(0);

    // Reopening lists the stored text, without pictures.
    const again = await t.call("GET", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(again.json.messages).toHaveLength(2);
    expect(again.json.messages[1].imageUrl).toBeUndefined();
  });

  it("refuses unsafe pictures before the model sees them, without counting", async () => {
    const p = await promptOf("image");
    const { json } = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    const bad = Buffer.alloc(64, 9).toString("base64");
    const r = await t.call("POST", `/try-chats/${json.chat.id}/messages`, {
      as: "lananh",
      body: {
        text: "hi",
        attachments: [
          { kind: "image", name: "x.jpg", frames: [{ mime: "image/jpeg", base64: bad }] },
        ],
      },
    });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("UNSAFE_MEDIA");
    expect(json.chat.remaining).toBe(9);
  });

  it("validates attachments: an image is one picture, a video at most 6 frames", async () => {
    const p = await promptOf("video");
    await setBalance("baongoc", 1);
    const { json } = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "baongoc" });
    const frame = { mime: "image/jpeg", base64: pic };
    const send = (attachments: unknown) =>
      t.call("POST", `/try-chats/${json.chat.id}/messages`, {
        as: "baongoc",
        body: { text: "describe", attachments },
      });
    expect((await send([{ kind: "image", name: "a", frames: [frame, frame] }])).status).toBe(400);
    expect((await send([{ kind: "video", name: "v", frames: Array(7).fill(frame) }])).status).toBe(
      400,
    );
    const ok = await send([{ kind: "video", name: "clip.mp4", frames: Array(6).fill(frame) }]);
    expect(ok.status).toBe(200);
    expect(ok.json.messages[1].text).toContain("6 picture");
    expect(ok.json.messages[1].imageUrl).toBeUndefined(); // video prompts never draw
  });

  it("refunds and drops a chat whose first message the model never answered", async () => {
    const p = await promptOf("app");
    await setBalance("baongoc", 1);
    const { json } = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "baongoc" });
    expect(await balance("baongoc")).toBe(0);
    const r = await t.call("POST", `/try-chats/${json.chat.id}/messages`, {
      as: "baongoc",
      body: { text: "please [fail]" },
    });
    expect(r.status).toBe(502);
    expect(r.json.error.details).toEqual({ refunded: true });
    expect(await balance("baongoc")).toBe(1);
    const info = await t.call("GET", `/prompts/${p.id}/try-chat`, { as: "baongoc" });
    expect(info.json.chat).toBeNull();
  });

  it("stops at the message limit, refuses without Credit, and is owner only", async () => {
    const p = await promptOf("app");
    await setBalance("baongoc", 1);
    const { json } = await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "baongoc" });
    await t.db.update(s.tryChats).set({ messagesUsed: 10 }).where(eq(s.tryChats.id, json.chat.id));
    const full = await t.call("POST", `/try-chats/${json.chat.id}/messages`, {
      as: "baongoc",
      body: { text: "one more" },
    });
    expect(full.status).toBe(409);
    // A full chat is not reused: a new one needs Credit, which baongoc no longer has.
    expect((await t.call("POST", `/prompts/${p.id}/try-chat`, { as: "baongoc" })).status).toBe(402);
    expect(
      (
        await t.call("POST", `/try-chats/${json.chat.id}/messages`, {
          as: "lananh",
          body: { text: "x" },
        })
      ).status,
    ).toBe(404);
    expect((await t.call("POST", `/prompts/${p.id}/try-chat`)).status).toBe(401);
  });
});

describe("parseChatReply", () => {
  it("reads JSON, and keeps plain text as the reply", () => {
    expect(parseChatReply('ok {"reply":"Hi","image_prompt":"a cat"}')).toEqual({
      reply: "Hi",
      imagePrompt: "a cat",
    });
    expect(parseChatReply('{"reply":"Hi","image_prompt":null}')).toEqual({
      reply: "Hi",
      imagePrompt: null,
    });
    expect(parseChatReply("Just text")).toEqual({ reply: "Just text", imagePrompt: null });
  });

  it("reads a cut-off JSON answer instead of showing raw JSON", () => {
    expect(parseChatReply('{"reply":"Here is your villain.","image_prompt')).toEqual({
      reply: "Here is your villain.",
      imagePrompt: null,
      partial: true,
    });
    expect(
      parseChatReply(
        '{"reply":"Done \\"ok\\"","image_prompt":"a warlord on a war rig at sunset, dust',
      ),
    ).toEqual({
      reply: 'Done "ok"',
      imagePrompt: "a warlord on a war rig at sunset, dust",
      partial: true,
    });
    expect(parseChatReply('{"reply":"Half a sentence')).toMatchObject({
      reply: "Half a sentence",
    });
  });
});

describe("try-chat when the free daily allowance is used up", () => {
  const quota429 = (async () =>
    new Response(
      JSON.stringify({
        success: false,
        errors: [{ message: "you have used up your daily free allocation of 10,000 neurons" }],
      }),
      { status: 429, headers: { "content-type": "application/json" } },
    )) as unknown as typeof fetch;

  it("Workers AI marks itself exhausted after a daily-allowance 429", async () => {
    const ai = createSystemAi(
      {
        AI_PROVIDER: "cloudflare",
        CF_ACCOUNT_ID: "acc",
        CF_AI_TOKEN: "tok",
        CF_IMAGE_MODEL: "img",
        CF_LLM_MODEL: "llm",
      },
      quota429,
    );
    expect(ai.quotaExhausted?.()).toBe(false);
    await expect(
      ai.chat.reply({ system: "s", history: [], text: "hi", images: [] }),
    ).rejects.toThrow(AiQuotaError);
    expect(ai.quotaExhausted?.()).toBe(true);
  });

  it("refunds a chat whose first message hit the quota, then refuses new chats before charging", async () => {
    let exhausted = false;
    const base = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
    const q = await createTestApi({
      ai: {
        ...base,
        quotaExhausted: () => exhausted,
        chat: {
          ...base.chat,
          reply: async () => {
            exhausted = true;
            throw new AiQuotaError("used up");
          },
        },
      },
      imageCheck: async () => [],
    });
    const p = (
      await q.db
        .select()
        .from(s.prompts)
        .where(and(eq(s.prompts.kind, "app"), eq(s.prompts.status, "published")))
        .limit(1)
    )[0]!;
    const id = (await q.db.select().from(s.profiles).where(eq(s.profiles.handle, "lananh")))[0]!.id;
    const before = (await creditBalances(q.db, id)).available;
    const { json } = await q.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    const r = await q.call("POST", `/try-chats/${json.chat.id}/messages`, {
      as: "lananh",
      body: { text: "hi" },
    });
    expect(r.status).toBe(429);
    expect(r.json.error.details).toEqual({ quota: true, refunded: true });
    expect((await creditBalances(q.db, id)).available).toBe(before);

    const info = await q.call("GET", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(info.json).toMatchObject({ busyToday: true, chat: null });
    const again = await q.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    expect(again.status).toBe(429);
    expect((await creditBalances(q.db, id)).available).toBe(before);
  }, 60_000);
});

describe("two things at once in a try-it chat", () => {
  it("opens and charges one chat for two clicks", async () => {
    const p = await promptOf("app");
    await setBalance("thuha", 5);
    const open = () => t.call("POST", `/prompts/${p.id}/try-chat`, { as: "thuha" });
    const both = await Promise.all([open(), open()]);
    expect(new Set(both.map((r) => r.json.chat.id)).size).toBe(1);
    expect(both.map((r) => r.json.charged).sort()).toEqual([false, true]);
    expect(await balance("thuha")).toBe(4);
  });

  it("keeps a chat that was answered while another first message failed", async () => {
    const second: { send?: () => Promise<{ status: number }> } = {};
    const base = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
    let calls = 0;
    const q = await createTestApi({
      ai: {
        ...base,
        chat: {
          ...base.chat,
          reply: async (input) => {
            if (++calls > 1) return base.chat.reply(input);
            // The second message is answered before the first one gives up.
            expect((await second.send!()).status).toBe(200);
            throw new Error("down");
          },
        },
      },
      imageCheck: async () => [],
    });
    const p = (
      await q.db
        .select()
        .from(s.prompts)
        .where(and(eq(s.prompts.kind, "app"), eq(s.prompts.status, "published")))
        .limit(1)
    )[0]!;
    const { json } = await q.call("POST", `/prompts/${p.id}/try-chat`, { as: "lananh" });
    const credit = async () => (await q.get("/me", "lananh")).json.viewer.credit.available;
    const paid = await credit();
    const send = () =>
      q.call("POST", `/try-chats/${json.chat.id}/messages`, { as: "lananh", body: { text: "hi" } });
    second.send = send;
    const r = await send();
    expect(r).toMatchObject({ status: 502, json: { error: { details: { refunded: false } } } });
    expect(await credit()).toBe(paid);
    const now = await q.get(`/prompts/${p.id}/try-chat`, "lananh");
    expect(now.json.chat.messagesUsed).toBe(1);
    expect(now.json.messages).toHaveLength(2);
  }, 60_000);
});

describe("own chat model (CHAT_URL)", () => {
  const env = {
    AI_PROVIDER: "cloudflare" as const,
    CF_ACCOUNT_ID: "acc",
    CF_AI_TOKEN: "tok",
    CF_IMAGE_MODEL: "img",
    CF_LLM_MODEL: "llm",
    CHAT_URL: "https://chat.example/v1/",
    CHAT_API_KEY: "secret",
  };
  const input = { system: "s", history: [], text: "hi", images: [] };

  it("asks the own model first, with its key, OpenAI-style", async () => {
    const calls: { url: string; auth?: string; body: { model: string } }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        auth: (init.headers as Record<string, string>).Authorization,
        body: JSON.parse(init.body as string),
      });
      return Response.json({ choices: [{ message: { content: '{"reply":"own"}' } }] });
    }) as unknown as typeof fetch;
    const ai = createSystemAi(env, fetcher);
    expect(ai.chat.provider).toBe("self-hosted");
    expect(ai.quotaExhausted).toBeUndefined();
    expect(await ai.chat.reply(input)).toBe('{"reply":"own"}');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: "https://chat.example/v1/chat/completions",
      auth: "Bearer secret",
      body: { model: "montakun-chat-4b" },
    });
  });

  it("falls back to Workers AI when the own model fails", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      if (url.startsWith("https://chat.example")) return new Response("down", { status: 502 });
      return Response.json({ success: true, result: { response: '{"reply":"cf"}' } });
    }) as unknown as typeof fetch;
    const ai = createSystemAi(env, fetcher);
    expect(await ai.chat.reply(input)).toBe('{"reply":"cf"}');
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("api.cloudflare.com");
  });
});
