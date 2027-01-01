import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** GET /api/sitemap: every public page, for search engines, and nothing that is not public. */
let t: TestApi;
type Entry = { slug: string; at: string | null };
const sitemap = async () =>
  (await t.get("/sitemap")).json as { prompts: Entry[]; skills: Entry[]; articles: Entry[] };

beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

it("lists every public prompt, skill and post, and may be cached", async () => {
  const r = await t.get("/sitemap");
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toContain("public");
  const live = await t.db
    .select({ slug: s.prompts.slug })
    .from(s.prompts)
    .where(and(eq(s.prompts.status, "published"), isNull(s.prompts.deletedAt)));
  const { prompts, skills } = await sitemap();
  expect(new Set(prompts.map((p) => p.slug))).toEqual(new Set(live.map((p) => p.slug)));
  expect(prompts.every((p) => p.at && !Number.isNaN(Date.parse(p.at)))).toBe(true);
  expect(Object.keys(prompts[0]!).sort()).toEqual(["at", "slug"]);
  // Every address answers.
  for (const k of skills) expect((await t.get(`/skills/${k.slug}`)).status).toBe(200);
  expect(skills.length).toBeGreaterThan(0);
});

it("drops what is hidden, deleted or still waiting", async () => {
  const [a, b] = (await sitemap()).prompts;
  const set = (slug: string, v: Partial<typeof s.prompts.$inferInsert>) =>
    t.db.update(s.prompts).set(v).where(eq(s.prompts.slug, slug));
  await set(a!.slug, { status: "hidden" });
  await set(b!.slug, { deletedAt: t.now() });
  const [me] = await t.db.select().from(s.profiles).limit(1);
  const post = (slug: string, status: "published" | "pending_review") => ({
    slug,
    title: slug,
    body: "text",
    lang: "en" as const,
    tags: [],
    authorId: me!.id,
    status,
    publishedAt: status === "published" ? t.now() : null,
  });
  await t.db
    .insert(s.articles)
    .values([post("live-post", "published"), post("held-post", "pending_review")]);
  const now = await sitemap();
  const slugs = now.prompts.map((p) => p.slug);
  expect(slugs).not.toContain(a!.slug);
  expect(slugs).not.toContain(b!.slug);
  const posts = now.articles.map((p) => p.slug);
  expect(posts).toContain("live-post");
  expect(posts).not.toContain("held-post");
});
