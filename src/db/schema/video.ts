import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { profiles, teams } from "./accounts";
import { deletedAt, id, timestamps } from "./_shared";

/** Montakun Video tables (CSDL §3–§10). Created now so auth, storage and Credit stay shared. */
export const aspect = pgEnum("aspect", ["16:9", "9:16"]);
export const assetKind = pgEnum("asset_kind", ["video", "image", "audio"]);
export const assetSource = pgEnum("asset_source", ["ai", "upload", "library"]);
export const assetStatus = pgEnum("asset_status", ["pending", "ready", "failed"]);
export const jobStatus = pgEnum("job_status", ["queued", "running", "done", "failed", "canceled"]);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    aspect: aspect("aspect").notNull().default("9:16"),
    /** Timeline JSON: the source of truth (validated with @montakun/timeline, ≤ 5 MB). */
    timeline: jsonb("timeline").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    /** Optimistic lock for PUT /api/projects/:id. */
    version: integer("version").notNull().default(1),
    durationSec: real("duration_sec").notNull().default(0),
    thumbnailKey: text("thumbnail_key"),
    deletedAt: deletedAt(),
    ...timestamps,
  },
  (t) => [index("projects_owner_idx").on(t.ownerId, t.updatedAt.desc())],
);

export const assets = pgTable("assets", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => profiles.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  kind: assetKind("kind").notNull(),
  source: assetSource("source").notNull(),
  status: assetStatus("status").notNull().default("pending"),
  name: text("name").notNull(),
  storageKey: text("storage_key").notNull(),
  thumbnailKey: text("thumbnail_key"),
  mime: text("mime"),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  durationSec: real("duration_sec"),
  width: integer("width"),
  height: integer("height"),
  fps: real("fps"),
  hasAudio: boolean("has_audio"),
  jobId: uuid("job_id"),
  deletedAt: deletedAt(),
  ...timestamps,
});

export const generationJobs = pgTable(
  "generation_jobs",
  {
    id: id(),
    serial: bigint("serial", { mode: "number" })
      .notNull()
      .default(sql`nextval('ticket_serial_seq')`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").references(() => teams.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    status: jobStatus("status").notNull().default("queued"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    providerJobId: text("provider_job_id"),
    input: jsonb("input").notNull(),
    promptHash: text("prompt_hash").notNull(),
    estimateUsd: numeric("estimate_usd", { precision: 10, scale: 4 }).notNull().default("0"),
    actualUsd: numeric("actual_usd", { precision: 10, scale: 4 }),
    creditCost: integer("credit_cost").notNull().default(0),
    countsQuota: boolean("counts_quota").notNull().default(true),
    progress: integer("progress"),
    assetId: uuid("asset_id"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    attempts: integer("attempts").notNull().default(0),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("generation_jobs_status_idx").on(t.status, t.updatedAt),
    index("generation_jobs_owner_idx").on(t.ownerId, t.createdAt),
  ],
);

export const promptCache = pgTable("prompt_cache", {
  hash: text("hash").primaryKey(),
  assetId: uuid("asset_id")
    .notNull()
    .references(() => assets.id, { onDelete: "cascade" }),
  hitCount: integer("hit_count").notNull().default(0),
  lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const quotaScope = pgEnum("quota_scope", ["user", "team"]);

export const quotaCounters = pgTable(
  "quota_counters",
  {
    scope: quotaScope("scope").notNull(),
    scopeId: uuid("scope_id").notNull(),
    day: date("day").notNull(),
    used: integer("used").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.scope, t.scopeId, t.day] })],
);

/** Append-only AI cost ledger (USD), separate from the Credit ledger. */
export const usageLedger = pgTable("usage_ledger", {
  id: id(),
  jobId: uuid("job_id").references(() => generationJobs.id),
  ownerId: uuid("owner_id").references(() => profiles.id),
  teamId: uuid("team_id").references(() => teams.id),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  quality: text("quality").notNull(),
  seconds: real("seconds").notNull(),
  unitPriceUsd: numeric("unit_price_usd", { precision: 10, scale: 4 }).notNull(),
  actualUsd: numeric("actual_usd", { precision: 10, scale: 4 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const providerConfig = pgTable("provider_config", {
  name: text("name").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  isDefault: boolean("is_default").notNull().default(false),
  userSelectable: boolean("user_selectable").notNull().default(false),
  modelId: text("model_id"),
  priceDraftUsd: numeric("price_draft_usd", { precision: 10, scale: 4 }).notNull().default("0"),
  priceFinalUsd: numeric("price_final_usd", { precision: 10, scale: 4 }).notNull().default("0"),
  ...timestamps,
});

export const exportLogs = pgTable("export_logs", {
  id: id(),
  ownerId: uuid("owner_id").references(() => profiles.id),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  durationSec: real("duration_sec"),
  elapsedMs: integer("elapsed_ms"),
  pipeline: text("pipeline"),
  resolution: text("resolution"),
  fps: integer("fps"),
  userAgent: text("user_agent"),
  success: boolean("success").notNull(),
  meta: jsonb("meta"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
