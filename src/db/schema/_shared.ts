import { sql } from "drizzle-orm";
import { customType, pgSequence, timestamp, uuid } from "drizzle-orm/pg-core";

export const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`);

export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const deletedAt = () => timestamp("deleted_at", { withTimezone: true });

export const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** One serial for every ticket, continuous across Prompts and Video (Nº 000482). */
export const ticketSerialSeq = pgSequence("ticket_serial_seq", { startWith: 1 });
