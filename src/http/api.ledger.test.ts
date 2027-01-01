import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { schema as s } from "../db";
import { refundCredit, spendCredit } from "../modules/credit";
import type { AppDeps } from "./types";
import { createTestApi, type TestApi } from "../test/api";

/**
 * MON-147: the balance is the sum of the lines the owner sees in the wallet, for every account and
 * after every kind of movement: gift, reward, release, spending, refund and taking back.
 */
let t: TestApi;
const TERRACES = "00000000-0000-4000-8000-000000000482";
const DAY = 86_400_000;

beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

type Entry = { id: string; type: string; amount: number; status: string };

async function lines(handle: string): Promise<Entry[]> {
  const all: Entry[] = [];
  for (let cursor: string | null = ""; cursor !== null;) {
    const page = (
      await t.get(
        `/credit/wallet?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        handle,
      )
    ).json.entries as { items: Entry[]; nextCursor: string | null };
    all.push(...page.items);
    cursor = page.nextCursor;
  }
  return all;
}

const sum = (rows: Entry[], status: string) =>
  rows.filter((r) => r.status === status).reduce((n, r) => n + r.amount, 0);

/** Checks every account and returns the kinds of lines seen. */
async function balanced(when: string) {
  const people = await t.db.select().from(s.profiles).where(eq(s.profiles.status, "active"));
  const types = new Set<string>();
  for (const { handle, id } of people) {
    const rows = await lines(handle);
    const stored = await t.db.select().from(s.creditLedger).where(eq(s.creditLedger.userId, id));
    expect(rows, `${when}: every line of ${handle} once`).toHaveLength(stored.length);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const { credit } = (await t.get("/me", handle)).json.viewer;
    expect(credit, `${when}: ${handle}`).toMatchObject({
      available: sum(rows, "available"),
      pending: sum(rows, "pending"),
    });
    expect(credit.available, `${when}: ${handle} is not in debt`).toBeGreaterThanOrEqual(0);
    rows.forEach((r) => types.add(r.type));
  }
  return types;
}

it("keeps every balance equal to its lines through every kind of movement", async () => {
  const deps = { db: t.db, now: t.now, env: t.env } as unknown as AppDeps;
  await balanced("at the start");

  await t.call("POST", "/internal/cron/all");
  await balanced("after rewards and releases");

  t.advance(15 * DAY);
  await t.call("POST", "/internal/cron/all");
  await balanced("after the hold");

  const [me] = await t.db.select().from(s.profiles).where(eq(s.profiles.handle, "minhthu"));
  await spendCredit(deps, { userId: me!.id, key: "ledger:a" });
  await spendCredit(deps, { userId: me!.id, key: "ledger:b" });
  await refundCredit(deps, { userId: me!.id, key: "ledger:b" });
  await balanced("after spending and a refund");

  const removed = await t.call("POST", `/admin/prompts/${TERRACES}/action`, {
    as: "admin",
    body: { action: "remove", note: "Stolen footage" },
  });
  expect(removed.status).toBe(200);
  const types = await balanced("after taking rewards back");
  expect([...types]).toEqual(
    expect.arrayContaining(["grant", "reward", "spend", "refund", "clawback"]),
  );
}, 60_000);
