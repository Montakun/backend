import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";
import { adminMailer } from "./mailer";

/** Feedback to the admin: language check, admin list, e-mail. */
let t: TestApi;
let mails: { subject: string; text: string }[];
let mailDown: boolean;
let verdict: string;

beforeEach(async () => {
  // Its own list per test: a delivery still running from the test before must not land here.
  const inbox: typeof mails = (mails = []);
  mailDown = false;
  verdict = '{"abusive": false}';
  t = await createTestApi({
    mailer: {
      enabled: true,
      send: async (m) => {
        if (mailDown) throw new Error("mail down");
        inbox.push(m);
      },
    },
    ai: {
      ...createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" }),
      chat: { provider: "test", model: "test", reply: async () => verdict },
    },
  });
}, 60_000);

const MESSAGE = "Nút sao chép không chạy trên Safari, mình bấm mà không thấy gì.";
const send = (message = MESSAGE, as: string | undefined = "giabao", extra = {}) =>
  t.call("POST", "/feedback", { as, body: { kind: "bug", message, ...extra } });
const list = async (status = "new") =>
  (await t.get(`/admin/feedback?status=${status}`, "admin")).json.items as {
    id: string;
    message: string;
  }[];
const job = () => t.call("POST", "/internal/cron/mail-feedback");

describe("sending feedback", () => {
  it("saves it for the admin and mails it with its page and author", async () => {
    expect((await send(MESSAGE, "giabao", { page: "/vi/p/pho-1" })).status).toBe(201);
    expect(await list()).toMatchObject([
      { kind: "bug", message: MESSAGE, page: "/vi/p/pho-1", author: { handle: "giabao" } },
    ]);
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    expect(mails[0]!.subject).toBe("[Montakun] Báo lỗi từ @giabao");
    expect(mails[0]!.text).toContain(MESSAGE);
    expect(mails[0]!.text).toContain("https://montakun.com/vi/p/pho-1");
    t.advance(3600_000);
    expect((await job()).json.processed).toBe(0);
    expect(mails).toHaveLength(1);
  });

  it("needs a signed-in person, a real message and a path on this site", async () => {
    expect(
      (await t.call("POST", "/feedback", { body: { kind: "bug", message: MESSAGE } })).status,
    ).toBe(401);
    expect((await send("ngắn")).status).toBe(400);
    for (const page of ["https://evil.test", "//evil.test", "/\\evil.test", "/a b"])
      expect((await send(MESSAGE, "giabao", { page })).status).toBe(400);
  });

  it("refuses insults, says which words, and does not count that against the limit", async () => {
    for (let i = 0; i < 6; i++) {
      const r = await send("Web như cái lồn, ĐỒ NGU!!!");
      expect(r.status).toBe(400);
      expect(r.json.error.details).toEqual({
        reason: "abusive_language",
        words: ["lồn", "đồ ngu"],
      });
    }
    expect(await list()).toEqual([]);
    for (let i = 0; i < 5; i++) expect((await send(`${MESSAGE} ${i}`)).status).toBe(201);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect((await send(MESSAGE, "minhthu")).status).toBe(201);
  });

  it("sets aside what only the LLM recognises, without a mail", async () => {
    verdict = '```json\n{"abusive": true}\n```';
    expect((await send("Người làm web này đúng là đ.ồ n.g.u hết sức")).status).toBe(201);
    await vi.waitFor(async () => expect(await list("flagged")).toHaveLength(1));
    expect(await list()).toEqual([]);
    t.advance(3600_000);
    await job();
    expect(mails).toEqual([]);
  });

  it("still delivers when the LLM gives no verdict", async () => {
    verdict = "sorry, I can't";
    await send();
    await vi.waitFor(() => expect(mails).toHaveLength(1));
  });
});

describe("e-mail", () => {
  it("retries a failed mail from the hourly job, all in one", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mailDown = true;
    await send(`${MESSAGE} 1`);
    await send(`${MESSAGE} 2`);
    await vi.waitFor(() => expect(quiet).toHaveBeenCalledTimes(2));
    quiet.mockRestore();
    mailDown = false;
    expect((await job()).json.processed).toBe(0); // too fresh: the request may still be sending
    t.advance(10 * 60_000);
    expect((await job()).json.processed).toBe(2);
    expect(mails.map((m) => m.subject)).toEqual(["[Montakun] 2 góp ý mới"]);
    expect((await job()).json.processed).toBe(0);
  });

  it("stops mailing one by one after 10 in an hour", async () => {
    for (const who of ["giabao", "minhthu", "quanghuy"])
      for (let i = 0; i < 4; i++) {
        const before = mails.length;
        expect((await send(`${MESSAGE} ${i}`, who)).status).toBe(201);
        if (before < 10) await vi.waitFor(() => expect(mails).toHaveLength(before + 1));
      }
    expect(mails).toHaveLength(10);
    t.advance(10 * 60_000);
    expect((await job()).json.processed).toBe(2);
    expect(mails).toHaveLength(11);
  });

  it("calls Cloudflare Email Sending, and is off without an address", async () => {
    expect(adminMailer({ FEEDBACK_EMAIL_FROM: "a@x.test" }).enabled).toBe(false);
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ success: true, result: { delivered: ["me@x.test"], permanent_bounces: [] } }),
    );
    const env = {
      FEEDBACK_EMAIL_TO: "me@x.test",
      FEEDBACK_EMAIL_FROM: "a@x.test",
      CF_ACCOUNT_ID: "acc",
      CF_AI_TOKEN: "tok",
    };
    await adminMailer(env, fetchFn as unknown as typeof fetch).send({ subject: "S", text: "T" });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send");
    expect(JSON.parse(String(init.body))).toEqual({
      to: "me@x.test",
      from: "a@x.test",
      subject: "S",
      text: "T",
    });
    const refused = async () =>
      Response.json({ success: false, errors: [{ message: "forbidden" }] }, { status: 403 });
    await expect(
      adminMailer(env, refused as unknown as typeof fetch).send({ subject: "S", text: "T" }),
    ).rejects.toThrow("403 forbidden");
  });
});

describe("admin", () => {
  it("lists page by page and marks feedback done; nobody else may", async () => {
    await send(`${MESSAGE} 1`);
    t.advance(1000);
    await send(`${MESSAGE} 2`);
    const p1 = (await t.get("/admin/feedback?limit=1", "admin")).json;
    expect(p1.items[0].message).toContain("2");
    const p2 = (await t.get(`/admin/feedback?limit=1&cursor=${p1.nextCursor}`, "admin")).json;
    expect(p2).toMatchObject({ items: [{ message: `${MESSAGE} 1` }], nextCursor: null });

    const path = `/admin/feedback/${p1.items[0].id}`;
    const done = { body: { status: "done" } };
    expect((await t.call("PATCH", path, { as: "giabao", ...done })).status).toBe(403);
    expect((await t.get("/admin/feedback", "giabao")).status).toBe(403);
    expect((await t.get("/admin/feedback")).status).toBe(401);
    expect((await t.call("PATCH", path, { as: "admin", ...done })).json).toEqual({
      status: "done",
    });
    expect(await list("done")).toHaveLength(1);
    expect(await list()).toHaveLength(1);
  });
});
