import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema as s } from "../db";
import { saveSettings } from "../modules/settings";
import type { VideoProvider } from "../modules/video";
import { createTestApi, type TestApi } from "../test/api";
import { fakeProvider } from "../test/video";

/** POST /api/jobs/:id/cancel (MON-18, Figma D13). The fake paid provider costs 0.20 for 5 s. */
const submit = vi.fn<VideoProvider["submit"]>();
const check = vi.fn<VideoProvider["check"]>();
const cancel = vi.fn<NonNullable<VideoProvider["cancel"]>>();
const me = "lananh";
let t: TestApi;
let n = 0;

beforeAll(async () => {
  t = await createTestApi({
    videoFactories: { fal: () => fakeProvider({ name: "fal", paid: true, submit, check, cancel }) },
  });
  await t.db.update(s.providerConfig).set({ isDefault: false });
  await t.db
    .update(s.providerConfig)
    .set({ enabled: true, isDefault: true, priceDraftUsd: "0.04" })
    .where(eq(s.providerConfig.name, "fal"));
}, 60_000);
beforeEach(async () => {
  submit.mockReset().mockResolvedValue({ externalId: "ext-1" });
  check.mockReset().mockResolvedValue({ status: "running" });
  cancel.mockReset().mockResolvedValue({ charged: false });
  await t.db.delete(s.usageLedger);
  await t.db.delete(s.generationJobs);
  await t.db.delete(s.quotaCounters);
  await saveSettings(t.db, { budget_usd: 20 });
});

const generate = () =>
  t.call("POST", "/generate", {
    as: me,
    body: { prompt: `a cat ${++n}`, duration: 5, aspect: "9:16" },
  });
const start = async () => (await generate()).json.id as string;
const stop = (id: string, as: string | undefined = me) =>
  t.call("POST", `/jobs/${id}/cancel`, { as });
const used = async () => (await t.get("/generate", me)).json.quota.user.used;
const costs = async () => (await t.db.select().from(s.usageLedger)).map((r) => r.actualUsd);

describe("a job that is still waiting", () => {
  it("ends, costs nothing and goes back into the quota and the budget", async () => {
    await saveSettings(t.db, { budget_usd: 0.2 });
    const id = await start();
    const r = await stop(id);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id, status: "canceled", error: null, asset: null });
    expect(cancel).toHaveBeenCalledWith("ext-1");
    expect(await used()).toBe(0);
    expect(await costs()).toEqual([]);
    expect((await generate()).status).toBe(201);
  });

  it("stays canceled: nobody asks the provider about it again", async () => {
    const id = await start();
    await stop(id);
    t.advance(60_000);
    check.mockResolvedValue({ status: "done", url: "/api/samples/mock-9x16-5s.mp4" });
    expect((await t.get(`/jobs/${id}`, me)).json.status).toBe("canceled");
    expect(check).not.toHaveBeenCalled();
  });
});

describe("a job the model has started", () => {
  it("is booked and stays counted, so canceling cannot drain the budget", async () => {
    cancel.mockResolvedValue({ charged: true });
    const id = await start();
    expect((await stop(id)).json.status).toBe("canceled");
    expect(await used()).toBe(1);
    expect(await costs()).toEqual(["0.2000"]);
  });

  it("is canceled and booked even when the provider does not answer", async () => {
    cancel.mockRejectedValue(new Error("fetch failed"));
    const id = await start();
    expect((await stop(id)).json.status).toBe("canceled");
    expect(await costs()).toEqual(["0.2000"]);
  });
});

describe("clicking again, or too late", () => {
  it("counts once, however often it is clicked", async () => {
    cancel.mockResolvedValue({ charged: true });
    const id = await start();
    const codes = (await Promise.all([stop(id), stop(id), stop(id)])).map((r) => r.json.status);
    expect(codes).toEqual(["canceled", "canceled", "canceled"]);
    expect((await stop(id)).status).toBe(200);
    expect(await costs()).toHaveLength(1);
    expect(await used()).toBe(1);
  });

  it("gives the quota back once", async () => {
    await start();
    const id = await start();
    await Promise.all([stop(id), stop(id)]);
    expect(await used()).toBe(1);
  });

  it("refuses a job that has ended", async () => {
    check.mockResolvedValue({ status: "failed", error: "PROVIDER_ERROR" });
    const id = await start();
    await t.get(`/jobs/${id}`, me);
    const r = await stop(id);
    expect(r.status).toBe(409);
    expect(r.json.error.details).toEqual({ status: "failed" });
  });

  it("belongs to the owner", async () => {
    const id = await start();
    expect((await stop(id, "khanhvy")).status).toBe(404);
    expect((await t.call("POST", `/jobs/${id}/cancel`)).status).toBe(401);
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("while something else is going on", () => {
  /** Cancels the only job from inside a provider call. */
  const cancelNow = async () => {
    const [job] = await t.db.select().from(s.generationJobs);
    return (await stop(job!.id)).json;
  };

  it.each([
    [false, []],
    [true, ["0.2000"]],
  ])("stops a job canceled while it was being sent (charged: %s)", async (charged, booked) => {
    cancel.mockResolvedValue({ charged });
    submit.mockImplementation(async () => {
      expect((await cancelNow()).status).toBe("canceled");
      expect(cancel).not.toHaveBeenCalled(); // no id yet
      return { externalId: "late" };
    });
    expect((await generate()).json.status).toBe("canceled");
    expect(cancel).toHaveBeenCalledWith("late");
    expect(await costs()).toEqual(booked);
    const [job] = await t.db.select().from(s.generationJobs);
    expect(job!.providerJobId).toBe("late");
  });

  it("books a job canceled while it was being sent, when the provider never answered", async () => {
    let giveUp!: (err: Error) => void;
    submit.mockReturnValueOnce(new Promise((_, reject) => (giveUp = reject)));
    const sending = generate();
    await vi.waitFor(() => expect(submit).toHaveBeenCalled());
    const [job] = await t.db.select().from(s.generationJobs);
    expect((await stop(job!.id)).json.status).toBe("canceled");
    giveUp(new DOMException("The operation timed out", "TimeoutError"));
    expect((await sending).json.status).toBe("canceled");
    expect(await costs()).toEqual(["0.2000"]);
  });

  it("saves no clip when canceled during its download", async () => {
    cancel.mockResolvedValue({ charged: true });
    const id = await start();
    check.mockImplementation(async () => {
      await cancelNow();
      return { status: "done", url: "/api/samples/mock-9x16-5s.mp4" };
    });
    expect((await t.get(`/jobs/${id}`, me)).json).toMatchObject({
      status: "canceled",
      asset: null,
    });
    expect(await t.db.select().from(s.assets).where(eq(s.assets.jobId, id))).toEqual([]);
    expect(await costs()).toEqual(["0.2000"]);
  });

  it("does not take the stopped request for a failed one", async () => {
    const id = await start();
    check.mockResolvedValue({ status: "failed", error: "PROVIDER_ERROR" });
    cancel.mockImplementation(async () => {
      expect((await t.get(`/jobs/${id}`, me)).json.status).toBe("running");
      return { charged: false };
    });
    expect((await stop(id)).json.status).toBe("canceled");
  });
});
