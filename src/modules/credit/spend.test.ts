import { beforeAll, describe, expect, it } from "vitest";
import { createTestApi, type TestApi } from "../../test/api";
import { ApiError, type AppDeps } from "../../http/types";
import { refundCredit, rewardVerifiedShare, spendCredit } from "./spend";

let t: TestApi;
const uid = async (handle: string) =>
  (await t.database.query<{ id: string }>(`select id from profiles where handle = '${handle}'`))[0]!
    .id;
const BANHMI = "00000000-0000-4000-8000-000000000470"; // @phuonglinh, published
const TERRACES = "00000000-0000-4000-8000-000000000482"; // @minhthu, published

const deps = () => ({ db: t.db, now: t.now }) as unknown as AppDeps;

beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

describe("try-run Credit", () => {
  it("every account starts with 3 Credit = 3 try-runs, once", async () => {
    const rows = await t.database.query<{ n: number }>(
      `select count(*)::int as n from credit_ledger where type = 'grant' and amount = 3`,
    );
    const users = await t.database.query<{ n: number }>(
      `select count(*)::int as n from profiles where status <> 'deleted'`,
    );
    expect(rows[0]!.n).toBe(users[0]!.n);
    const me = (await t.get("/me", "quanghuy")).json.viewer.credit;
    expect(me.tryRunCost).toBe(1);
    expect(me.available).toBeGreaterThanOrEqual(3);
  });

  it("spends 1 per run, never twice for the same run, refunds a failed run, then stops at 0", async () => {
    const userId = await uid("quanghuy");
    const start = (await t.get("/me", "quanghuy")).json.viewer.credit.available as number;
    const a = await spendCredit(deps(), { userId, key: "tryrun:a" });
    expect(a).toMatchObject({ cost: 1, available: start - 1, charged: true });
    expect(await spendCredit(deps(), { userId, key: "tryrun:a" })).toMatchObject({
      charged: false,
      available: start - 1,
    });
    expect(await refundCredit(deps(), { userId, key: "tryrun:a" })).toEqual({ refunded: 1 });
    expect(await refundCredit(deps(), { userId, key: "tryrun:a" })).toEqual({ refunded: 0 });
    expect(await refundCredit(deps(), { userId, key: "tryrun:never" })).toEqual({ refunded: 0 });
    // Concurrent runs cannot overdraw.
    const runs = await Promise.allSettled(
      Array.from({ length: start + 2 }, (_, i) => spendCredit(deps(), { userId, key: `c${i}` })),
    );
    expect(runs.filter((r) => r.status === "fulfilled")).toHaveLength(start);
    const failed = runs.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ApiError);
    expect((failed.reason as ApiError).code).toBe("INSUFFICIENT_CREDIT");
    expect((await t.get("/me", "quanghuy")).json.viewer.credit.available).toBe(0);
  }, 30_000);

  it("rewards a verified share once, only when valid and published", async () => {
    expect(
      await rewardVerifiedShare(deps(), { promptId: BANHMI, verdict: "invalid" }),
    ).toMatchObject({ granted: false, reason: "not_valid" });
    expect(await rewardVerifiedShare(deps(), { promptId: BANHMI, verdict: "valid" })).toEqual({
      granted: true,
      amount: 1,
      reason: "granted",
    });
    expect(await rewardVerifiedShare(deps(), { promptId: BANHMI, verdict: "valid" })).toMatchObject(
      { granted: false, reason: "already_rewarded" },
    );
    expect(
      await rewardVerifiedShare(deps(), {
        promptId: "00000000-0000-4000-8000-000000000999",
        verdict: "valid",
      }),
    ).toMatchObject({ granted: false, reason: "not_published" });
    const rows = await t.database.query<{ amount: number; status: string }>(
      `select amount, status from credit_ledger where idempotency_key = 'share:${BANHMI}'`,
    );
    expect(rows).toEqual([{ amount: 1, status: "available" }]);
  });

  it("caps share rewards per day", async () => {
    await t.call("PATCH", "/admin/settings", { as: "admin", body: { share_reward_daily_cap: 0 } });
    expect(
      await rewardVerifiedShare(deps(), { promptId: TERRACES, verdict: "valid" }),
    ).toMatchObject({ granted: false, reason: "daily_cap" });
  });
});
