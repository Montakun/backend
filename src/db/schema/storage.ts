import { bigint, index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./accounts";

export const uploadPurpose = pgEnum("upload_purpose", [
  "prompt-media",
  "avatar",
  "cover",
  "skill-file",
  "library",
]);
export const uploadStatus = pgEnum("upload_status", ["pending", "uploaded"]);

/**
 * Every upload URL the backend signed. The stored mime is what we serve the file with
 * (never the client's header at download time), and keys are checked against it on POST /prompts.
 */
export const uploads = pgTable(
  "uploads",
  {
    key: text("key").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    purpose: uploadPurpose("purpose").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    fileName: text("file_name").notNull(),
    status: uploadStatus("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
  },
  (t) => [index("uploads_owner_idx").on(t.ownerId, t.createdAt)],
);
