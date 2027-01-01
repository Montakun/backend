import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { falWebhookVerifier } from "../modules/video";
import { createTestApi, type TestApi } from "../test/api";

/** fal reports a finished clip (MON-91): POST /api/webhooks/fal, signed with fal's Ed25519 key. */
const falKeys = generateKeyPairSync("ed25519");
const jwk = (k: KeyObject) => ({ x: k.export({ format: "jwk" }).x });
const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
const JWKS = "https://rest.fal.ai/.well-known/jwks.json";

function signed(id: string, at: number, body = "{}", key = falKeys.privateKey) {
  const timestamp = String(Math.floor(at / 1000));
  const digest = createHash("sha256").update(body).digest("hex");
  return {
    "x-fal-webhook-request-id": id,
    "x-fal-webhook-user-id": "u1",
    "x-fal-webhook-timestamp": timestamp,
    "x-fal-webhook-signature": sign(
      null,
      Buffer.from(`${id}\nu1\n${timestamp}\n${digest}`),
      key,
    ).toString("hex"),
  };
}

describe("POST /api/webhooks/fal", () => {
  let t: TestApi;
  let n = 0;
  let status: string;
  const f = vi.fn(async (input: string | URL | Request, _?: RequestInit) => {
    const url = String(input);
    if (url === JWKS) return Response.json({ keys: [jwk(falKeys.publicKey)] });
    if (url.endsWith("/status")) return Response.json({ status });
    if (url.includes("/requests/")) return Response.json({ video: { url: "https://cdn/a.mp4" } });
    if (url.startsWith("https://queue.fal.run/")) return Response.json({ request_id: `r${++n}` });
    return new Response(mp4);
  });

  beforeAll(async () => {
    t = await createTestApi({
      env: { FAL_KEY: "k", WEBHOOK_BASE_URL: "https://api.example.com/", EDGE_SECRET: "" },
    });
    await t.db.update(s.providerConfig).set({ isDefault: false });
    await t.db
      .update(s.providerConfig)
      .set({ enabled: true, isDefault: true })
      .where(eq(s.providerConfig.name, "fal"));
  }, 60_000);
  beforeEach(() => {
    status = "COMPLETED";
    f.mockClear();
    vi.stubGlobal("fetch", f);
  });
  afterEach(() => vi.unstubAllGlobals());

  const start = async () => {
    const r = await t.call("POST", "/generate", {
      as: "lananh",
      body: { prompt: `a cat ${n}`, duration: 5, aspect: "9:16" },
    });
    return { id: r.json.id as string, externalId: `r${n}` };
  };
  const hook = (headers: Record<string, string>, body = "{}", provider = "fal") =>
    t.app.request(`/api/webhooks/${provider}`, { method: "POST", headers, body });
  const row = async (id: string) =>
    (await t.db.select().from(s.generationJobs).where(eq(s.generationJobs.id, id)))[0]!;

  it("tells fal where to call, and saves the clip without anybody polling", async () => {
    const { id, externalId } = await start();
    const submitted = new URL(String(f.mock.calls[0]![0]));
    expect(submitted.searchParams.get("fal_webhook")).toBe(
      "https://api.example.com/api/webhooks/fal",
    );
    expect((await hook(signed(externalId, Date.now()))).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: "done", assetId: id });
  });

  it("changes nothing when the same message comes again, or twice at once", async () => {
    const { id, externalId } = await start();
    const h = signed(externalId, Date.now());
    const codes = (await Promise.all([hook(h), hook(h)])).map((r) => r.status);
    // The second one meets the first at work: fal is told to come back, and then gets a yes.
    expect(codes).toContain(200);
    expect((await hook(h)).status).toBe(200);
    expect(await t.db.select().from(s.assets).where(eq(s.assets.jobId, id))).toHaveLength(1);
    expect(await t.db.select().from(s.usageLedger).where(eq(s.usageLedger.jobId, id))).toHaveLength(
      1,
    );
  });

  it("does not take the message's word for the result", async () => {
    const { id, externalId } = await start();
    status = "IN_PROGRESS";
    const body = JSON.stringify({ status: "OK", payload: { video: { url: "https://evil/x" } } });
    expect((await hook(signed(externalId, Date.now(), body), body)).status).toBe(503);
    expect((await row(id)).status).toBe("running");
  });

  it("refuses messages that are not from fal", async () => {
    const { id, externalId } = await start();
    const stranger = generateKeyPairSync("ed25519").privateKey;
    const good = signed(externalId, Date.now());
    for (const [headers, body] of [
      [{}, "{}"],
      [signed(externalId, Date.now(), "{}", stranger), "{}"],
      [good, '{"changed":1}'],
      [{ ...good, "x-fal-webhook-request-id": "r0" }, "{}"],
      [signed(externalId, Date.now() - 301_000), "{}"],
      [{ ...good, "x-fal-webhook-timestamp": "NaN" }, "{}"],
      [{ ...good, "x-fal-webhook-signature": "zz" }, "{}"],
    ] as [Record<string, string>, string][])
      expect((await hook(headers, body)).status).toBe(401);
    expect((await row(id)).status).toBe("running");
  });

  it("answers 404 for an unknown job, and for providers without webhooks", async () => {
    expect((await hook(signed("nope", Date.now()))).status).toBe(404);
    expect((await hook({}, "{}", "mock")).status).toBe(404);
    expect((await hook({}, "{}", "sora")).status).toBe(404);
  });
});

describe("fal's public keys", () => {
  it("are kept for a day, and fetched again for an unknown signature at most every 5 minutes", async () => {
    let now = Date.now();
    let current = falKeys;
    const fetcher = vi.fn(async () => Response.json({ keys: [jwk(current.publicKey)] }));
    const check = falWebhookVerifier(fetcher, () => now);
    const verify = (key = current.privateKey) =>
      check(new Headers(signed("r", now, "{}", key)), new TextEncoder().encode("{}"));
    expect(await verify()).toBe("r");
    expect(await verify()).toBe("r");
    expect(fetcher).toHaveBeenCalledTimes(1);

    const stranger = generateKeyPairSync("ed25519").privateKey;
    for (let i = 0; i < 5; i++) expect(await verify(stranger)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);

    current = generateKeyPairSync("ed25519"); // fal changes its key
    now += 5 * 60_000;
    expect(await verify()).toBe("r");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("missing means try again later, not a bad signature", async () => {
    const check = falWebhookVerifier(async () => new Response("", { status: 500 }));
    const headers = new Headers(signed("r", Date.now()));
    await expect(check(headers, new TextEncoder().encode("{}"))).rejects.toThrow("fal keys: 500");
  });
});
