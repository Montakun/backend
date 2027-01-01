import { asc, eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** "Related prompts" under a prompt (MON-128): what they share decides, then popularity. */
type Prompt = typeof s.prompts.$inferSelect;
let t: TestApi;
let all: Prompt[];
let tag: string;
let skill: string;

beforeAll(async () => {
  t = await createTestApi();
  await t.db.delete(s.promptTags);
  await t.db.delete(s.promptSkills);
  tag = (await t.db.select().from(s.tags).limit(1))[0]!.id;
  skill = (await t.db.select().from(s.skills).limit(1))[0]!.id;
  // Every prompt alone with its model, and none more popular than another.
  const rows = await t.db.select().from(s.prompts).orderBy(asc(s.prompts.serial));
  for (const p of rows)
    await t.db
      .update(s.prompts)
      .set({ model: `model ${p.serial}`, likeCount: 0 })
      .where(eq(s.prompts.id, p.id));
  all = rows.filter((p) => p.status === "published" && !p.deletedAt);
}, 60_000);

const related = async (p: Prompt) =>
  (await t.get(`/prompts/${p.slug}`)).json.related.map((r: { id: string }) => r.id) as string[];

it("puts a shared skill before shared tags, tags before the model, and fills up with its kind", async () => {
  const p = all[0]!;
  // Of another kind, so that nothing but what they share can bring them here.
  const [bySkill, byTag, byModel, stranger, hidden] = all.filter((x) => x.kind !== p.kind);
  await t.db
    .insert(s.promptSkills)
    .values([p, bySkill!].map((x) => ({ promptId: x.id, skillId: skill })));
  await t.db
    .insert(s.promptTags)
    .values([p, byTag!, hidden!].map((x) => ({ promptId: x.id, tagId: tag })));
  await t.db
    .update(s.prompts)
    .set({ model: `model ${p.serial}`, likeCount: 5 })
    .where(eq(s.prompts.id, byModel!.id));
  await t.db.update(s.prompts).set({ likeCount: 999 }).where(eq(s.prompts.id, stranger!.id));
  await t.db.update(s.prompts).set({ status: "hidden" }).where(eq(s.prompts.id, hidden!.id));

  const ids = await related(p);
  expect(ids.slice(0, 3)).toEqual([bySkill!.id, byTag!.id, byModel!.id]);
  expect(ids).not.toContain(p.id);
  expect(ids).not.toContain(stranger!.id);
  expect(ids).not.toContain(hidden!.id);
  const kinds = ids.slice(3).map((id) => all.find((x) => x.id === id)!.kind);
  expect(kinds.length).toBeGreaterThan(0);
  expect(new Set(kinds)).toEqual(new Set([p.kind]));
});
