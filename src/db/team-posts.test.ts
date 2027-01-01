import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDb } from "../test/db";
import { publishTeamPosts, schema as s, teamPosts } from "./index";

// Most of these build a database of their own, which alone takes about 4 s on a busy CI machine.
describe("team blog posts", { timeout: 20_000 }, () => {
  it("have what a member's post needs, and a slug that fits a URL", () => {
    const posts = teamPosts();
    expect(posts.length).toBeGreaterThan(0);
    for (const p of posts) {
      expect(p.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(p.body.length).toBeGreaterThan(100);
      expect(p.body.length).toBeLessThan(20_000);
      expect(p.translation.body.length).toBeGreaterThan(100);
      expect(p.tags.length).toBeLessThanOrEqual(5);
      for (const t of p.tags) expect(t).toMatch(/^[^\sA-Z]{1,32}$/);
    }
  });

  it("are published once, and stay down when an admin takes one down", async () => {
    const { db } = await createTestDb();
    const [first] = teamPosts();
    const all = await db.select().from(s.articles);
    expect(all.map((a) => a.slug).sort()).toEqual(teamPosts().map((p) => p.slug));

    await db.update(s.articles).set({ status: "hidden" }).where(eq(s.articles.slug, first!.slug));
    expect(await publishTeamPosts(db, "admin")).toEqual([]);
    const [row] = await db.select().from(s.articles).where(eq(s.articles.slug, first!.slug));
    expect(row!.status).toBe("hidden");
  }, 30_000);

  it("give an older copy its translation, unless its text was changed", async () => {
    const { db } = await createTestDb();
    const [first, second] = teamPosts();
    await db.update(s.articles).set({ translation: null, tags: ["old"] });
    await db.update(s.articles).set({ body: "changed" }).where(eq(s.articles.slug, second!.slug));
    expect(await publishTeamPosts(db, "admin")).toEqual([]);
    const row = async (slug: string) =>
      (await db.select().from(s.articles).where(eq(s.articles.slug, slug)))[0]!;
    expect(await row(first!.slug)).toMatchObject({
      translation: first!.translation,
      tags: first!.tags,
    });
    expect(await row(second!.slug)).toMatchObject({ translation: null, body: "changed" });
  }, 30_000);

  it("wait for the team's account", async () => {
    const { db } = await createTestDb({ seed: false });
    expect(await publishTeamPosts(db, "montakun_curator")).toEqual([]);
  }, 30_000);
});
