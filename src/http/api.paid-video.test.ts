import { eq } from "drizzle-orm";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** The real Veo adapter (MON-74) behind the API, with fal's servers played by fetch. */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi({ env: { FAL_KEY: "k" } });
}, 60_000);
afterEach(() => vi.unstubAllGlobals());

const body = { prompt: "a cat", duration: 5, aspect: "9:16" };

it("stays on the free mock until the owner switches a paid provider on", async () => {
  const f = vi.fn();
  vi.stubGlobal("fetch", f);
  expect((await t.call("POST", "/generate", { as: "lananh", body })).status).toBe(201);
  expect(f).not.toHaveBeenCalled();
});

it("makes, books and stores a 6 s Veo clip when 5 s are asked for", async () => {
  await t.db.update(s.providerConfig).set({ isDefault: false });
  await t.db
    .update(s.providerConfig)
    .set({ enabled: true, isDefault: true })
    .where(eq(s.providerConfig.name, "veo"));
  const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
  const answers: Record<string, () => Response> = {
    "https://queue.fal.run/fal-ai/veo3.1/lite": () => Response.json({ request_id: "r9" }),
    "https://queue.fal.run/fal-ai/veo3.1/requests/r9/status": () =>
      Response.json({ status: "COMPLETED" }),
    "https://queue.fal.run/fal-ai/veo3.1/requests/r9": () =>
      Response.json({ video: { url: "https://v3.fal.media/a.mp4" } }),
    "https://v3.fal.media/a.mp4": () => new Response(mp4),
  };
  const f = vi.fn(async (url: string, _?: RequestInit) => answers[url]!());
  vi.stubGlobal("fetch", f);

  const { id } = (await t.call("POST", "/generate", { as: "lananh", body })).json;
  const job = (await t.get(`/jobs/${id}`, "lananh")).json;
  expect(job).toMatchObject({ status: "done", duration: 5, asset: { durationSec: 6 } });
  const [row] = await t.db.select().from(s.usageLedger).where(eq(s.usageLedger.jobId, id));
  expect(row).toMatchObject({
    provider: "veo",
    model: "fal-ai/veo3.1/lite",
    seconds: 6,
    unitPriceUsd: "0.0300",
    actualUsd: "0.1800",
  });
  // Our fal key goes to fal's API only, not to the server the clip is on.
  const download = f.mock.calls.find(([url]) => url === "https://v3.fal.media/a.mp4")!;
  expect(JSON.stringify(download)).not.toContain("Key k");
});
