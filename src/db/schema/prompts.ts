import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import type { StoredNeeds } from "../../shared/needs";
import { deletedAt, id, timestamps, tsvector } from "./_shared";

export const promptKind = pgEnum("prompt_kind", ["image", "video", "app", "agent"]);
export const promptLang = pgEnum("prompt_lang", ["en", "vi"]);
export const promptStatus = pgEnum("prompt_status", [
  "draft",
  "pending_review",
  "published",
  "hidden",
  "removed",
]);
export const promptLicense = pgEnum("prompt_license", ["cc-by-4.0", "cc0", "custom"]);
export const mediaKind = pgEnum("media_kind", ["image", "video", "screenshot"]);
export const skillKind = pgEnum("skill_kind", ["workflow", "skill_md", "lora", "tool", "other"]);

/** CSDL §12. Readable by anyone when status = published (RLS). */
export const prompts = pgTable(
  "prompts",
  {
    id: id(),
    serial: bigint("serial", { mode: "number" })
      .notNull()
      .unique()
      .default(sql`nextval('ticket_serial_seq')`),
    slug: text("slug").notNull().unique(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    kind: promptKind("kind").notNull(),
    title: text("title").notNull(),
    promptText: text("prompt_text").notNull(),
    negativePrompt: text("negative_prompt"),
    /** Language the author wrote in; the prompt is never rewritten (SRS §12 i18n). */
    lang: promptLang("lang").notNull(),
    /**
     * Machine translations cached on demand: { en?: {prompt}, vi?: {…} }. Only seed prompts have a
     * translated title too.
     */
    translations: jsonb("translations")
      .$type<Partial<Record<"en" | "vi", { title?: string; prompt: string }>>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** What it is for, one short line per language, shown on cards. Written by the author or the LLM. */
    purpose: jsonb("purpose")
      .$type<Partial<Record<"en" | "vi", string>>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** What it takes to use it (shared/needs.ts), shown on cards. Null until it is first published. */
    needs: text("needs").$type<StoredNeeds>(),
    model: text("model").notNull(),
    params: jsonb("params")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    license: promptLicense("license").notNull().default("cc-by-4.0"),
    /** Generation seed, when the author gave one. */
    seed: bigint("seed", { mode: "number" }),
    remixOf: uuid("remix_of"),
    status: promptStatus("status").notNull().default("draft"),
    likeCount: integer("like_count").notNull().default(0),
    validLikeScore: real("valid_like_score").notNull().default(0),
    copyCount: integer("copy_count").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    saveCount: integer("save_count").notNull().default(0),
    /** Automatic moderation findings at publish time (keyword list today, NSFW/phash later). */
    moderationFlags: jsonb("moderation_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** First time the author asked to publish; counts toward the 20 posts per day limit. */
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    remixCount: integer("remix_count").notNull().default(0),
    /**
     * Where an imported prompt came from (data pipeline, Montakun/crawl-tools). Null for prompts
     * posted on Montakun. source_url is unique so a post is never imported twice.
     */
    sourcePlatform: text("source_platform"),
    sourceUrl: text("source_url"),
    sourceAuthor: text("source_author"),
    sourcePostedAt: timestamp("source_posted_at", { withTimezone: true }),
    /** sha256 of the normalized prompt text: the same prompt reposted elsewhere is skipped. */
    contentHash: text("content_hash"),
    searchTsv: tsvector("search_tsv"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    deletedAt: deletedAt(),
    ...timestamps,
  },
  (t) => [
    index("prompts_feed_idx").on(t.status, t.publishedAt.desc(), t.id),
    index("prompts_author_idx").on(t.authorId, t.createdAt),
    index("prompts_search_idx").using("gin", t.searchTsv),
    index("prompts_submitted_idx").on(t.authorId, t.submittedAt),
    uniqueIndex("prompts_source_url_key")
      .on(t.sourceUrl)
      .where(sql`${t.sourceUrl} is not null`),
    index("prompts_content_hash_idx").on(t.contentHash),
  ],
);

/** CSDL §13. Files live on R2; width/height/blurhash reserve space (no layout shift). */
export const promptMedia = pgTable(
  "prompt_media",
  {
    id: id(),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    kind: mediaKind("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime"),
    posterKey: text("poster_key"),
    variants: jsonb("variants")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    blurhash: text("blurhash"),
    durationSec: real("duration_sec"),
    phash: text("phash"),
    nsfwScore: real("nsfw_score"),
    ...timestamps,
  },
  (t) => [uniqueIndex("prompt_media_order_key").on(t.promptId, t.position)],
);

export const skills = pgTable("skills", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  kind: skillKind("kind").notNull(),
  description: text("description"),
  url: text("url"),
  fileKey: text("file_key"),
  /** Who wrote the skill (GitHub owner or person); not the account that imported it. */
  authorName: text("author_name"),
  authorUrl: text("author_url"),
  /** Source repo facts when known (GitHub crawl): stars and SPDX licence id. */
  sourceStars: integer("source_stars"),
  sourceLicense: text("source_license"),
  createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
  ...timestamps,
});

export const promptSkills = pgTable(
  "prompt_skills",
  {
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.promptId, t.skillId] })],
);

export const tags = pgTable("tags", {
  id: id(),
  name: text("name").notNull().unique(),
});

export const promptTags = pgTable(
  "prompt_tags",
  {
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.promptId, t.tagId] })],
);
