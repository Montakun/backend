import { PGlite } from "@electric-sql/pglite";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { vector } from "@electric-sql/pglite-pgvector";
import type { SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

/** Drizzle over either PGlite or postgres-js; services only see this type. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Database {
  db: Db;
  kind: "pglite" | "postgres";
  /** Runs a multi-statement SQL script (bootstrap, tests). Must not contain BEGIN/COMMIT. */
  exec(sqlText: string): Promise<void>;
  /**
   * Runs a multi-statement SQL script inside one transaction on one connection (migrations).
   * postgres-js refuses a bare BEGIN on a pool, so transactions always go through here.
   */
  execInTransaction(sqlText: string): Promise<void>;
  /** Plain query returning rows, for the migration runner. */
  query<T>(sqlText: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/** Postgres compiled to WASM, in process. In memory unless a data folder is given. */
export async function openPglite(dataDir?: string): Promise<Database> {
  const client = await PGlite.create({ dataDir, extensions: { unaccent, vector } });
  return {
    db: drizzlePglite(client, { schema }) as unknown as Db,
    kind: "pglite",
    exec: async (s) => {
      await client.exec(s);
    },
    execInTransaction: async (s) => {
      await client.transaction(async (tx) => {
        await tx.exec(s);
      });
    },
    query: async <T>(s: string, p?: unknown[]) => (await client.query<T>(s, p)).rows,
    close: () => client.close(),
  };
}

/**
 * Real Postgres (Docker, Supabase). Use the Supabase pooler URL (port 6543, transaction mode)
 * in serverless functions; `prepare: false` is required there.
 */
export function openPostgres(url: string): Database {
  const client = postgres(url, { prepare: false, max: 5, onnotice: () => {} });
  return {
    db: drizzlePostgres(client, { schema }) as unknown as Db,
    kind: "postgres",
    exec: async (s) => {
      await client.unsafe(s).simple();
    },
    execInTransaction: async (s) => {
      await client.begin(async (tx) => {
        await tx.unsafe(s).simple();
      });
    },
    query: async <T>(s: string, p?: unknown[]) =>
      (await client.unsafe(s, (p ?? []) as never[])) as unknown as T[],
    close: () => client.end(),
  };
}

/** Raw SQL through Drizzle, with rows normalized across PGlite ({ rows }) and postgres-js (array). */
export async function rowsOf<T>(db: Db, query: SQL): Promise<T[]> {
  const r = (await db.execute(query)) as unknown;
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}
