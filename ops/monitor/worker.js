/**
 * Montakun uptime monitor: a Cloudflare Worker on a 10-minute cron trigger. It runs outside Render,
 * Fly.io and Vercel, so it can report any of them being down.
 *
 * Every run it
 *  - calls the Render backend, which also keeps the free instance awake (it sleeps after 15 min),
 *  - loads the website, and /api/health through it,
 *  - checks the Fly.io standby once a day, and whenever Render is down (waking it costs money),
 *  - e-mails ALERT_TO when a check starts failing, every 6 hours while it fails, and when it is back.
 *
 * Bindings: STATE (KV), EMAIL (send_email). Variables: see wrangler.jsonc.
 */
const REMIND_MS = 6 * 3600_000;
/** Unexpected backend errors within 10 minutes that count as an incident. */
const ERROR_LIMIT = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Tries `check` up to three times; resolves to null when it passes, else to the last reason. */
export async function failing(check, { tries = 3, waitMs = 10_000 } = {}) {
  let reason = "";
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(waitMs);
    try {
      reason = (await check()) ?? "";
      if (!reason) return null;
    } catch (e) {
      reason = e?.name === "TimeoutError" ? "không trả lời (timeout)" : String(e?.message ?? e);
    }
  }
  return reason;
}

const get = (url, timeoutMs) =>
  fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "user-agent": "montakun-monitor" },
    cf: { cacheTtl: 0 },
  });

async function backendProblem(base, timeoutMs) {
  const res = await get(`${base}/api/health?deep=1`, timeoutMs);
  const body = await res.json().catch(() => null);
  if (body?.dbOk === false) return "backend chạy nhưng không nối được database (Supabase)";
  if (!res.ok || !body?.ok) return `HTTP ${res.status}`;
  if (body.errors10m >= ERROR_LIMIT)
    return `${body.errors10m} lỗi 500 trong 10 phút gần đây, xem log của backend`;
  return null;
}

async function siteProblem(site) {
  const page = await get(`${site}/en`, 30_000);
  if (!page.ok) return `trang chủ trả HTTP ${page.status}`;
  if (!(await page.text()).includes("Montakun")) return "trang chủ không có nội dung Montakun";
  const api = await get(`${site}/api/health`, 30_000);
  if (!api.ok) return `trang mở được nhưng /api trả HTTP ${api.status}`;
  return null;
}

/** What to e-mail for one check, given its saved state: null, or { mail, next }. */
export function transition(prev, name, reason, now) {
  if (reason && !prev?.since)
    return { mail: `[Montakun] LỖI: ${name}`, next: { since: now, mailed: now } };
  if (reason && now - prev.mailed >= REMIND_MS)
    return { mail: `[Montakun] VẪN LỖI: ${name}`, next: { ...prev, mailed: now } };
  if (!reason && prev?.since) return { mail: `[Montakun] ĐÃ HẾT LỖI: ${name}`, next: null };
  return null;
}

const when = (ms) =>
  new Date(ms).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour12: false });

export async function run(env, now = Date.now(), options = {}) {
  const send = (subject, text) =>
    env.EMAIL.send({
      to: env.ALERT_TO,
      from: { email: env.ALERT_FROM, name: "Montakun Monitor" },
      subject,
      text,
    });

  const [render, site] = await Promise.all([
    failing(() => backendProblem(env.RENDER_URL, 45_000), options),
    failing(() => siteProblem(env.SITE_URL), options),
  ]);
  const results = [
    ["Backend chính (Render)", "render", render],
    ["Website (Vercel)", "site", site],
  ];
  const at = new Date(now);
  const daily = at.getUTCHours() === 20 && at.getUTCMinutes() < 10; // 03:00 in Vietnam
  if (render || daily)
    results.push([
      "Backend dự phòng (Fly.io)",
      "fly",
      await failing(() => backendProblem(env.FLY_URL, 60_000), options),
    ]);

  const links = `Website: ${env.SITE_URL}\nRender: https://dashboard.render.com\nFly.io: https://fly.io/dashboard\nVercel: https://vercel.com/dashboard\nSupabase: https://supabase.com/dashboard`;
  if (!(await env.STATE.get("started"))) {
    await send(
      "[Montakun] Đã bật giám sát",
      `Từ giờ bạn sẽ nhận email ở đây khi backend, website hoặc database gặp sự cố.\nKiểm tra mỗi 10 phút.\n\n${links}`,
    );
    await env.STATE.put("started", String(now));
  }
  for (const [name, key, reason] of results) {
    const prev = JSON.parse((await env.STATE.get(key)) ?? "null");
    const step = transition(prev, name, reason, now);
    if (!step) continue;
    const lines = [reason ? `Lý do: ${reason}` : `Đã hoạt động lại.`, `Lúc: ${when(now)}`];
    if (prev?.since) lines.push(`Bắt đầu lỗi: ${when(prev.since)}`);
    if (key === "render" && reason)
      lines.push(
        "Website tự chuyển sang backend dự phòng trên Fly.io cho tới khi Render sống lại.",
      );
    // Mail first: if sending fails, the state stays unsaved and the next run tries again.
    await send(step.mail, `${lines.join("\n")}\n\n${links}`);
    if (step.next) await env.STATE.put(key, JSON.stringify(step.next));
    else await env.STATE.delete(key);
  }
  return Object.fromEntries(results.map(([, key, reason]) => [key, reason ?? "ok"]));
}

export default {
  async scheduled(_event, env) {
    console.warn(JSON.stringify(await run(env)));
  },
};
