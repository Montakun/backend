import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { prompts } from "./prompts";
import { id } from "./_shared";

/** member: somebody ran it with their own tool and told us; site: our own model ran it here. */
export const trialSource = pgEnum("trial_source", ["member", "site"]);
export const trialVerdict = pgEnum("trial_verdict", ["works", "outdated"]);

/**
 * Real runs of a shared prompt, for "Last tried: date, model" on its page. One row per person,
 * prompt and source: a newer run replaces the older one, so nobody counts twice.
 */
export const promptTrials = pgTable(
  "prompt_trials",
  {
    id: id(),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    source: trialSource("source").notNull(),
    /** Members only: a run on the site proves that it ran, not that the result was good. */
    verdict: trialVerdict("verdict"),
    /** The model that really ran it, which may differ from prompts.model. */
    model: text("model").notNull(),
    triedAt: timestamp("tried_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("prompt_trials_once_key").on(t.promptId, t.userId, t.source),
    index("prompt_trials_latest_idx").on(t.promptId, t.triedAt.desc()),
  ],
);
