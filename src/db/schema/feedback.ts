import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { id, timestamps } from "./_shared";

export const feedbackKind = pgEnum("feedback_kind", ["bug", "idea", "other"]);
/** flagged: the system LLM found insults the word list missed; kept, but never e-mailed. */
export const feedbackStatus = pgEnum("feedback_status", ["new", "done", "flagged"]);

/** What people write to the admin about the site itself (not about one prompt: see reports). */
export const feedback = pgTable(
  "feedback",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    kind: feedbackKind("kind").notNull(),
    message: text("message").notNull(),
    /** Path of the page the person came from, e.g. /vi/p/pho-1. */
    page: text("page"),
    status: feedbackStatus("status").notNull().default("new"),
    /** When the LLM gave a verdict on the language; null = not judged (yet). */
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** When the admin was e-mailed about it; null = still to send. */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("feedback_status_idx").on(t.status, t.createdAt.desc()),
    index("feedback_unsent_idx")
      .on(t.createdAt)
      .where(sql`${t.emailedAt} is null and ${t.status} = 'new'`),
  ],
);
