import type { BackendEnv } from "../env";
import { openPglite, openPostgres, type Database } from "./client";
import { applyMigrations } from "./migrate";
import { seedDatabase } from "./seed";
import { publishTeamPosts } from "./team-posts";

export * from "./client";
export { applyMigrations, migrationFiles, supabaseDir } from "./migrate";
export { seedDatabase, isSeeded, seedUserId, seedPromptId, SEED_ADMIN_HANDLE } from "./seed";
export { publishTeamPosts, teamPosts } from "./team-posts";
export * as schema from "./schema";

/**
 * Opens the database chosen by DATABASE_URL (ADR 0003 §2):
 * - unset → PGlite in process, with bootstrap + migrations + seed applied;
 * - set → postgres-js; migrations and new team blog posts only with DB_MIGRATE=1, seed only
 *   with SEED=1.
 */
export async function openDatabase(env: BackendEnv, now?: () => Date): Promise<Database> {
  if (!env.DATABASE_URL) {
    const database = await openPglite(env.PGLITE_DATA_DIR);
    await applyMigrations(database);
    await seedDatabase(database.db, now?.());
    return database;
  }
  const database = openPostgres(env.DATABASE_URL);
  if (env.DB_MIGRATE) {
    await applyMigrations(database);
    try {
      await publishTeamPosts(database.db, env.IMPORT_AUTHOR_HANDLE, now?.());
    } catch (err) {
      // A bad post must not keep the API from starting.
      console.error("team blog posts failed", err instanceof Error ? err.message : err);
    }
  }
  if (env.SEED) await seedDatabase(database.db, now?.());
  return database;
}
