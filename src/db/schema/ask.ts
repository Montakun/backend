import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { profiles } from "./accounts";
import { id } from "./_shared";

/**
 * pgvector column without a fixed size: the embedding model is still being chosen
 * (EmbeddingGemma 768 vs bge-m3 1024, 2026-12-20), so rows carry their model and size and
 * every query filters on the model. Values go in and out as "[0.1,0.2,…]" text.
 */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "extensions.vector",
  toDriver: (v) => `[${v.join(",")}]`,
  fromDriver: (v) => JSON.parse(String(v)) as number[],
});

/** What a row of `embeddings` describes: a prompt or a skill. */
export const embeddingSubject = pgEnum("embedding_subject", ["prompt", "skill"]);

/**
 * Embeddings for the assistant's semantic search (hybrid RAG, architecture doc 2026-12-20).
 * One row per subject and model, so two models can be compared on the same data.
 */
export const embeddings = pgTable(
  "embeddings",
  {
    subject: embeddingSubject("subject").notNull(),
    subjectId: uuid("subject_id").notNull(),
    model: text("model").notNull(),
    dims: integer("dims").notNull(),
    /** sha256 of the embedded text: a changed prompt or skill gets embedded again. */
    contentHash: text("content_hash").notNull(),
    embedding: vector("embedding").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.subject, t.subjectId, t.model] }),
    index("embeddings_model_idx").on(t.model, t.subject),
  ],
);

export const askMode = pgEnum("ask_mode", ["answer", "search", "clarify"]);

/**
 * One question to the assistant. Free questions per Vietnam day are counted from these rows
 * (mode answer, not cached, not paid); a paid question carries its Credit spend key. Mode
 * clarify is a question back about a vague description (`answer` holds it): never counted.
 */
export const askMessages = pgTable(
  "ask_messages",
  {
    id: id(),
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    /** sha256 of the folded question, for the 24 h answer cache. */
    questionHash: text("question_hash").notNull(),
    lang: text("lang").notNull(),
    mode: askMode("mode").notNull(),
    answer: text("answer"),
    /** Ranked results with their scores: { prompts: [{id, score}], skills: [...] }. */
    results: jsonb("results").notNull().default({}),
    model: text("model"),
    cached: boolean("cached").notNull().default(false),
    paid: boolean("paid").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ask_messages_user_idx").on(t.userId, t.createdAt.desc()),
    index("ask_messages_cache_idx").on(t.questionHash, t.createdAt.desc()),
  ],
);
