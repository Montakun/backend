import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { id } from "./_shared";

export const creditEntryType = pgEnum("credit_entry_type", [
  "reward",
  "purchase",
  "spend",
  "clawback",
  "expire",
  "grant",
  "refund",
]);
export const creditStatus = pgEnum("credit_status", ["pending", "available", "revoked"]);

/**
 * CSDL §17. Shared by Prompts and Video. Append-only: a trigger in
 * supabase/migrations blocks UPDATE of amount and every DELETE. Only the service role writes.
 * Credit is internal: it is never converted to money, transferred or withdrawn.
 */
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "restrict" }),
    amount: integer("amount").notNull(),
    type: creditEntryType("type").notNull(),
    source: jsonb("source")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: creditStatus("status").notNull(),
    availableAt: timestamp("available_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("credit_ledger_user_idx").on(t.userId, t.createdAt.desc()),
    index("credit_ledger_release_idx")
      .on(t.availableAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);
