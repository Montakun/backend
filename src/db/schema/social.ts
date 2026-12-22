import { sql } from "drizzle-orm";
import {
  boolean,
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
import { prompts } from "./prompts";
import { deletedAt, id, timestamps } from "./_shared";

/** CSDL §15. weight is null until the scoring job runs ("Cách tính" §9). */
export const likes = pgTable(
  "likes",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    dwellMs: integer("dwell_ms"),
    weight: real("weight"),
    weightReason: text("weight_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.promptId] }),
    index("likes_unscored_idx")
      .on(t.createdAt)
      .where(sql`${t.weight} is null`),
  ],
);

export const saves = pgTable(
  "saves",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.promptId] })],
);

export const comments = pgTable("comments", {
  id: id(),
  promptId: uuid("prompt_id")
    .notNull()
    .references(() => prompts.id, { onDelete: "cascade" }),
  authorId: uuid("author_id")
    .notNull()
    .references(() => profiles.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id"),
  body: text("body").notNull(),
  hidden: boolean("hidden").notNull().default(false),
  deletedAt: deletedAt(),
  ...timestamps,
});

export const follows = pgTable(
  "follows",
  {
    followerId: uuid("follower_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    followeeId: uuid("followee_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.followerId, t.followeeId] })],
);

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    /** like_milestone | comment | follow | credit_available | report_result | moderation */
    kind: text("kind").notNull(),
    actorId: uuid("actor_id").references(() => profiles.id, { onDelete: "set null" }),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    payload: jsonb("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt.desc())],
);

export const reportTarget = pgEnum("report_target", ["prompt", "comment", "user", "article"]);
export const reportReason = pgEnum("report_reason", [
  "nsfw",
  "deepfake",
  "jailbreak",
  "repost",
  "spam",
  "copyright",
  "other",
]);
export const reportStatus = pgEnum("report_status", ["open", "resolved", "rejected"]);
export const moderationAction = pgEnum("moderation_action", [
  "approve",
  "hide",
  "remove",
  "ban",
  "revoke_credit",
  "restore",
  "unban",
  "flag",
]);

export const reports = pgTable(
  "reports",
  {
    id: id(),
    reporterId: uuid("reporter_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    targetType: reportTarget("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    reason: reportReason("reason").notNull(),
    note: text("note"),
    status: reportStatus("status").notNull().default("open"),
    ...timestamps,
  },
  (t) => [uniqueIndex("reports_once_key").on(t.reporterId, t.targetType, t.targetId)],
);

export const moderationActions = pgTable("moderation_actions", {
  id: id(),
  actorId: uuid("actor_id").references(() => profiles.id),
  targetType: reportTarget("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  action: moderationAction("action").notNull(),
  reason: text("reason"),
  meta: jsonb("meta")
    .$type<Record<string, unknown>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
