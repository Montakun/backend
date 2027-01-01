import { desc } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import { isPublic } from "./cards";
import { isPublicSkill } from "./skills";

/** A sitemap file may hold 50,000 addresses, for everything together. */
export const SITEMAP_MAX = { prompts: 40_000, skills: 5_000, articles: 4_000 };

/** Address and date of every public prompt, newest first. Nothing else, so the answer stays small. */
export async function promptAddresses(db: Db) {
  const rows = await db
    .select({ slug: s.prompts.slug, at: s.prompts.publishedAt })
    .from(s.prompts)
    .where(isPublic())
    .orderBy(desc(s.prompts.publishedAt), desc(s.prompts.id))
    .limit(SITEMAP_MAX.prompts);
  return rows.map((r) => ({ slug: r.slug, at: r.at?.toISOString() ?? null }));
}

/** Skills that a public prompt uses; the others answer 404. */
export async function skillAddresses(db: Db) {
  const rows = await db
    .select({ slug: s.skills.slug, at: s.skills.createdAt })
    .from(s.skills)
    .where(isPublicSkill)
    .orderBy(desc(s.skills.createdAt), desc(s.skills.id))
    .limit(SITEMAP_MAX.skills);
  return rows.map((r) => ({ slug: r.slug, at: r.at.toISOString() }));
}
