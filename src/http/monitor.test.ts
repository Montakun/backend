import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JavaScript Worker, deployed on Cloudflare as it is
import { run, transition } from "../../ops/monitor/worker.js";

const HOUR = 3600_000;
const T0 = Date.UTC(2026, 11, 22, 5, 0);

function setup(answers: { render: () => Response; site: () => Response; fly?: () => Response }) {
  const kv = new Map<string, string>([["started", "1"]]);
  const mails: string[] = [];
  const called: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    called.push(url);
    if (url.startsWith("https://render")) return answers.render();
    if (url.startsWith("https://fly")) return (answers.fly ?? answers.render)();
    return answers.site();
  });
  const env = {
    RENDER_URL: "https://render.test",
    FLY_URL: "https://fly.test",
    SITE_URL: "https://site.test",
    ALERT_TO: "to@example.com",
    ALERT_FROM: "from@example.com",
    STATE: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => void kv.set(k, v),
      delete: async (k: string) => void kv.delete(k),
    },
    EMAIL: { send: async (m: { subject: string }) => void mails.push(m.subject) },
  };
  return { mails, called, at: (now: number) => run(env, now, { waitMs: 0 }) };
}
const healthy = () => Response.json({ ok: true, dbOk: true, errors10m: 0 });
const page = () => new Response("<h1>Montakun</h1>");
afterEach(() => vi.unstubAllGlobals());

describe("uptime monitor", () => {
  it("stays quiet when all is well and does not wake the standby", async () => {
    const m = setup({ render: healthy, site: page });
    expect(await m.at(T0)).toEqual({ render: "ok", site: "ok" });
    expect(m.mails).toEqual([]);
    expect(m.called.some((u) => u.startsWith("https://fly"))).toBe(false);
  });

  it("mails once when Render dies, again after 6 hours, and when it is back", async () => {
    let up = false;
    const m = setup({
      render: () => (up ? healthy() : new Response("", { status: 502 })),
      site: page,
      fly: healthy,
    });
    await m.at(T0);
    await m.at(T0 + HOUR);
    expect(m.mails).toEqual(["[Montakun] LỖI: Backend chính (Render)"]);
    await m.at(T0 + 6 * HOUR);
    expect(m.mails).toHaveLength(2);
    up = true;
    await m.at(T0 + 7 * HOUR);
    await m.at(T0 + 8 * HOUR);
    expect(m.mails).toHaveLength(3);
    expect(m.mails[2]).toContain("ĐÃ HẾT LỖI");
  });

  it("reports the website, the database and bursts of 500s", async () => {
    const site = setup({ render: healthy, site: () => new Response("", { status: 500 }) });
    expect((await site.at(T0)).site).toContain("500");
    const db = setup({
      render: () => Response.json({ ok: false, dbOk: false }, { status: 503 }),
      site: page,
    });
    expect((await db.at(T0)).render).toContain("database");
    const burst = setup({
      render: () => Response.json({ ok: true, dbOk: true, errors10m: 9 }),
      site: page,
    });
    expect((await burst.at(T0)).render).toContain("9 lỗi 500");
  });

  it("does nothing without a change", () => {
    expect(transition(null, "x", null, T0)).toBeNull();
    expect(transition({ since: T0, mailed: T0 }, "x", "down", T0 + HOUR)).toBeNull();
  });
});
