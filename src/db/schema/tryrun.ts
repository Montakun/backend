import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { prompts } from "./prompts";
import { id } from "./_shared";

/** "Try it" runs of a shared image/video prompt on the system model (1 run = try_run_cost Credit). */
export const tryRunKind = pgEnum("try_run_kind", ["image", "video"]);
export const tryRunStatus = pgEnum("try_run_status", ["running", "done", "failed"]);

export const tryRuns = pgTable(
  "try_runs",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    kind: tryRunKind("kind").notNull(),
    status: tryRunStatus("status").notNull().default("running"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    providerJobId: text("provider_job_id"),
    /** Video URL when done. Images are returned inline and not kept. */
    resultUrl: text("result_url"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("try_runs_user_idx").on(t.userId, t.createdAt.desc()),
    index("try_runs_created_idx").on(t.createdAt),
  ],
);

export const verificationVerdict = pgEnum("verification_verdict", ["valid", "invalid", "error"]);

/** System LLM checks of a shared prompt. Append-only history; the newest row is the answer. */
export const promptVerifications = pgTable(
  "prompt_verifications",
  {
    id: id(),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    verdict: verificationVerdict("verdict").notNull(),
    /** Short reasons shown to the author, in the prompt's language. */
    reasons: jsonb("reasons")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    summary: text("summary").notNull().default(""),
    model: text("model").notNull(),
    /** prompts.updated_at when checked: a later edit makes this result stale. */
    promptUpdatedAt: timestamp("prompt_updated_at", { withTimezone: true }).notNull(),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prompt_verifications_prompt_idx").on(t.promptId, t.createdAt.desc())],
);

/**
 * "Try it" chats (2026-12-18): one chat = try_run_cost Credit for up to try_chat_messages user
 * messages with the system model. Attached images and video frames are sent to the model once
 * and never stored; only the text and a short note of what was attached are kept.
 */
export const tryChatRole = pgEnum("try_chat_role", ["user", "assistant"]);

export const tryChats = pgTable(
  "try_chats",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    messageLimit: integer("message_limit").notNull(),
    messagesUsed: integer("messages_used").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("try_chats_user_prompt_idx").on(t.userId, t.promptId, t.createdAt.desc()),
    index("try_chats_created_idx").on(t.createdAt),
  ],
);

export const tryChatMessages = pgTable(
  "try_chat_messages",
  {
    id: id(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => tryChats.id, { onDelete: "cascade" }),
    role: tryChatRole("role").notNull(),
    text: text("text").notNull(),
    /** What the user attached, e.g. [{ kind: "video", name: "clip.mp4", frames: 6 }]. */
    attachments: jsonb("attachments")
      .$type<{ kind: "image" | "video"; name: string; frames: number }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The image prompt the assistant drew from (image prompts only); the picture is not kept. */
    imagePrompt: text("image_prompt"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("try_chat_messages_chat_idx").on(t.chatId, t.createdAt),
    index("try_chat_messages_created_idx").on(t.role, t.createdAt),
  ],
);
