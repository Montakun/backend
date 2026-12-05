import { applyMigrations, openPglite, seedDatabase, type Database } from "../db";

/** Fixed clock for tests: Friday 4 Dec 2026, 16:00 in Hà Nội. */
export const TEST_NOW = new Date("2026-12-04T09:00:00Z");

/** A fresh in-memory PGlite with bootstrap, migrations and (by default) the seed. One per test file. */
export async function createTestDb(opts: { seed?: boolean; now?: Date } = {}): Promise<Database> {
  const database = await openPglite();
  await applyMigrations(database);
  if (opts.seed !== false) await seedDatabase(database.db, opts.now ?? TEST_NOW);
  return database;
}
