import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { promptLangSchema } from "../shared/core";
import type { Db } from "./client";
import * as s from "./schema";

/**
 * Blog posts written by the Montakun team: content/blog/<slug>.md, a small front matter (title,
 * lang, tags) and Markdown, plus <slug>.<other language>.md with the translation. They are read in a pull request, so the system LLM does not check them.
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

/** The front matter fields and the Markdown below it. */
function read(dir: string, file: string) {
  const [, head, body] =
    /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(readFileSync(join(dir, file), "utf8")) ?? [];
  if (!head || !body) throw new Error(`content/blog/${file}: no front matter`);
  const fields = Object.fromEntries(
    head.split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
  return { fields, body: body.trim() };
}

export function teamPosts(dir = postsDir()) {
  return readdirSync(dir)
    .filter((f) => /^[^.]+\.md$/.test(f))
    .sort()
    .map((f) => {
      const slug = f.slice(0, -3);
      const { fields, body } = read(dir, f);
      const meta = frontMatter.parse(fields);
      const other = read(dir, `${slug}.${meta.lang === "vi" ? "en" : "vi"}.md`);
      const { title } = frontMatter.pick({ title: true }).parse(other.fields);
      return { slug, ...meta, body, translation: { title, body: other.body } };
    });
}

/**
 * Publishes the team's posts that this database has never had, under the account `handle`.
 * A post already there keeps its text and status, also when an admin hid or deleted it; it only
 * gets the translation it lacks (and its tags), as long as its text is still the file's.
 * Without that account nothing happens. Returns the new slugs.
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
  const posts = teamPosts();
  const rows = await db
    .insert(s.articles)
    .values(
      posts.map((p) => ({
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
  for (const p of posts)
    await db
      .update(s.articles)
      .set({ translation: p.translation, tags: p.tags })
      .where(
        and(
          eq(s.articles.slug, p.slug),
          eq(s.articles.authorId, author.id),
          eq(s.articles.title, p.title),
          eq(s.articles.body, p.body),
          isNull(s.articles.translation),
        ),
      );
  return rows.map((r) => r.slug);
}
