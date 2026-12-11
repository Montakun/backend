import { backendEnv, seedBlockedReason } from "../env";
import { applyMigrations, openPglite, openPostgres, seedDatabase } from "./index";

// pnpm db:migrate | pnpm db:seed — against DATABASE_URL (or a throwaway PGlite to try them out).
try {
  process.loadEnvFile(".env");
} catch {
  // no .env
}
const command = process.argv[2];
const env = backendEnv();
const seedBlocked = command === "seed" ? seedBlockedReason(env) : null;
if (seedBlocked) {
  console.error(seedBlocked);
  process.exit(1);
}
const database = env.DATABASE_URL
  ? openPostgres(env.DATABASE_URL)
  : await openPglite(env.PGLITE_DATA_DIR);
try {
  if (command === "migrate" || command === "seed" || !env.DATABASE_URL) {
    const ran = await applyMigrations(database);
    console.warn(`migrations applied: ${ran.length ? ran.join(", ") : "none (up to date)"}`);
  }
  if (command === "seed") {
    const inserted = await seedDatabase(database.db);
    console.warn(inserted ? "seed inserted" : "seed already present, nothing to do");
  }
} finally {
  await database.close();
}
