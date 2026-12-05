import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

/**
 * Server-only Drizzle client. Use the Supabase pooler URL (port 6543, transaction mode)
 * in serverless functions; `prepare: false` is required there.
 */
export function createDb(url: string) {
  const client = postgres(url, { prepare: false, max: 5 });
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof createDb>;
