import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { promptLangSchema } from "../shared/core";
import type { Db } from "./client";
import * as s from "./schema";

/**
 * Blog posts written by the Montakun team: content/blog/<slug>.md, a small front matter (title,
 * lang, tags) and Markdown. They are read in a pull request, so the system LLM does not check them.
 */
const frontMatter = z.object({
  title: z.string().min(5).max(150),
  lang: promptLangSchema,
  tags: z.string().transform((t) =>
    t
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  ),
});

/** content/blog, looked up like supabase/ (see migrate.ts). */
function postsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "content/blog"),
    resolve(here, "../../content/blog"),
    resolve(here, "../content/blog"),
  ];
  const found = candidates.find((d) => existsSync(d));
  if (!found) throw new Error(`content/blog not found (looked in ${candidates.join(", ")})`);
  return found;
}

export function teamPosts(dir = postsDir()) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const [, head, body] =
        /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(readFileSync(join(dir, f), "utf8")) ?? [];
      if (!head || !body) throw new Error(`content/blog/${f}: no front matter`);
      const fields = Object.fromEntries(
        head.split("\n").map((line) => {
          const at = line.indexOf(":");
          return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
        }),
      );
      return { slug: f.slice(0, -3), ...frontMatter.parse(fields), body: body.trim() };
    });
}

/**
 * Publishes the team's posts that this database has never had, under the account `handle`.
 * A post already there is left alone, also when an admin hid or deleted it; so changing a file
 * does not change a published post. Without that account nothing happens. Returns the new slugs.
 */
export async function publishTeamPosts(
  db: Db,
  handle: string,
  now = new Date(),
): Promise<string[]> {
  const [author] = await db
    .select({ id: s.profiles.id })
    .from(s.profiles)
    .where(sql`lower(${s.profiles.handle}) = ${handle}`);
  if (!author) return [];
  const rows = await db
    .insert(s.articles)
    .values(
      teamPosts().map((p) => ({
        ...p,
        authorId: author.id,
        status: "published" as const,
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing({ target: s.articles.slug })
    .returning({ slug: s.articles.slug });
  return rows.map((r) => r.slug);
}
