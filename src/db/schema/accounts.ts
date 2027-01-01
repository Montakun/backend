import { sql } from "drizzle-orm";
import {
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";
import { id, timestamps } from "./_shared";

export const userRole = pgEnum("user_role", ["user", "admin"]);
export const accountStatus = pgEnum("account_status", ["active", "disabled", "banned", "deleted"]);

export const teams = pgTable("teams", {
  id: id(),
  name: text("name").notNull().unique(),
  dailyQuota: integer("daily_quota"),
  ...timestamps,
});

/** 1-1 with auth.users (CSDL §1 + §19). Credit balance is never stored here. */
export const profiles = pgTable(
  "profiles",
  {
    id: uuid("id")
      .primaryKey()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    handle: text("handle").notNull(),
    displayName: text("display_name").notNull(),
    avatarUrl: text("avatar_url"),
    coverUrl: text("cover_url"),
    bio: text("bio"),
    links: jsonb("links")
      .$type<{ label: string; url: string }[]>()
      .default(sql`'[]'::jsonb`),
    locale: text("locale").notNull().default("en"),
    role: userRole("role").notNull().default("user"),
    status: accountStatus("status").notNull().default("active"),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    trustScore: real("trust_score").notNull().default(50),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** Asked to be told when Montakun Video opens (MON-128). Null: did not ask, or took it back. */
    videoNewsAt: timestamp("video_news_at", { withTimezone: true }),
    badges: jsonb("badges")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`),
    ...timestamps,
  },
  (t) => [uniqueIndex("profiles_handle_key").on(sql`lower(${t.handle})`)],
);

export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  ...timestamps,
});

export const adminAuditLog = pgTable("admin_audit_log", {
  id: id(),
  actorId: uuid("actor_id").references(() => profiles.id),
  action: text("action").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
