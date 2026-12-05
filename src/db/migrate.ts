import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "./client";

/**
 * Finds the supabase/ folder: next to the working directory (pnpm dev, Docker), or relative
 * to this file (src/db → ../../supabase, dist → ../supabase).
 */
export function supabaseDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "supabase"),
    resolve(here, "../../supabase"),
    resolve(here, "../supabase"),
  ];
  const found = candidates.find((d) => existsSync(join(d, "migrations")));
  if (!found) throw new Error(`supabase/migrations not found (looked in ${candidates.join(", ")})`);
  return found;
}

export function migrationFiles(dir = supabaseDir()) {
  return readdirSync(join(dir, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => ({
      version: f.split("_")[0]!,
      name: f.replace(/^\d+_/, "").replace(/\.sql$/, ""),
      sql: readFileSync(join(dir, "migrations", f), "utf8").replaceAll(
        "--> statement-breakpoint",
        "",
      ),
    }));
}

/**
 * bootstrap.sql, then every migration not yet recorded in supabase_migrations.schema_migrations
 * (the table the Supabase CLI writes, so a project pushed with `supabase db push` is skipped).
 * Each file runs on its own, so enum values added in one file can be used by the next.
 */
export async function applyMigrations(database: Database, dir = supabaseDir()): Promise<string[]> {
  await database.exec(readFileSync(join(dir, "bootstrap.sql"), "utf8"));
  const applied = new Set(
    (
      await database.query<{ version: string }>(
        "select version from supabase_migrations.schema_migrations",
      )
    ).map((r) => r.version),
  );
  const ran: string[] = [];
  for (const m of migrationFiles(dir)) {
    if (applied.has(m.version)) continue;
    try {
      await database.exec(`begin;\n${m.sql}\ncommit;`);
    } catch (e) {
      await database.exec("rollback;").catch(() => {});
      throw new Error(`Migration ${m.version}_${m.name} failed: ${(e as Error).message}`);
    }
    await database.query(
      "insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)",
      [m.version, m.name],
    );
    ran.push(m.version);
  }
  return ran;
}
