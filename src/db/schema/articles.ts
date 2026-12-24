import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { promptLang, promptStatus } from "./prompts";
import { deletedAt, id, timestamps } from "./_shared";

export interface ArticleCheck {
  verdict: "valid" | "invalid" | "error";
  reasons: string[];
  summary: string;
  model: string;
}

/** The same post in the site's other language. */
export interface ArticleTranslation {
  title: string;
  body: string;
}

/** Blog posts: what members think about and learn from working with AI. The body is Markdown. */
export const articles = pgTable(
  "articles",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    lang: promptLang("lang").notNull(),
    /** The post in the other language (vi for an en post, and the reverse); null = none. */
    translation: jsonb("translation").$type<ArticleTranslation>(),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Never "draft": drafts stay in the author's browser. */
    status: promptStatus("status").notNull(),
    moderationFlags: jsonb("moderation_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The system LLM's last answer about the text as it is now; null = never asked. */
    check: jsonb("check_result").$type<ArticleCheck>(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    deletedAt: deletedAt(),
    ...timestamps,
  },
  (t) => [
    index("articles_feed_idx").on(t.status, t.publishedAt.desc(), t.id),
    index("articles_author_idx").on(t.authorId, t.createdAt.desc()),
  ],
);
