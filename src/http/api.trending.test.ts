import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { schema as s } from "../db";
import { vnWeekStart } from "../shared/core";
import { createTestApi, type TestApi } from "../test/api";

/** ?tab=top-week: the order, worked out here in another way, through every page. */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

it("orders by this week's valid likes, then by date, on every page", async () => {
  const people = await t.db.select({ id: s.profiles.id }).from(s.profiles);
  const live = await t.db
    .select()
    .from(s.prompts)
    .where(and(eq(s.prompts.status, "published"), isNull(s.prompts.deletedAt)));
  const monday = vnWeekStart(t.now()).getTime();
  await t.db.delete(s.likes);
  // Ties, fractions, a like from last week, one without a weight yet, and prompts with none.
  const rows = live.slice(0, 9).flatMap((p, i) =>
    people.slice(0, 1 + (i % 4)).map((u, k) => ({
      userId: u.id,
      promptId: p.id,
      weight: k === 3 ? null : [1, 0.3, 0.5][k]!,
      createdAt: new Date(k === 2 ? monday - 1000 : monday + 1000 * (k + 1)),
    })),
  );
  await t.db.insert(s.likes).values(rows);

  const score = (id: string) =>
    rows
      .filter((l) => l.promptId === id && l.weight !== null && l.createdAt.getTime() >= monday)
      .reduce((n, l) => n + l.weight!, 0);
  const expected = [...live]
    .sort(
      (a, b) =>
        score(b.id) - score(a.id) ||
        b.publishedAt!.getTime() - a.publishedAt!.getTime() ||
        (a.id < b.id ? 1 : -1),
    )
    .map((p) => p.serial);
  expect(new Set(live.map((p) => score(p.id))).size).toBeGreaterThan(2);

  const seen: number[] = [];
  for (let cursor: string | null = ""; cursor !== null;) {
    const page: { items: { serial: number }[]; nextCursor: string | null } = (
      await t.get(`/prompts?tab=top-week&limit=2${cursor ? `&cursor=${cursor}` : ""}`)
    ).json;
    seen.push(...page.items.map((p) => p.serial));
    cursor = page.nextCursor;
  }
  expect(seen).toEqual(expected);
});
