import { PGlite } from "@electric-sql/pglite";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Applies every file in supabase/migrations to an in-memory Postgres (PGlite) with a stub of
 * Supabase's auth schema, then checks the rules that protect money-like data.
 * No Docker or Supabase project needed, so it runs in CI.
 */
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations");
const UID = "11111111-1111-1111-1111-111111111111";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite({ extensions: { unaccent } });
  await db.exec(`
    create schema extensions; create schema auth;
    create role anon; create role authenticated; create role service_role;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `);
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync(join(dir, f), "utf8").replaceAll("--> statement-breakpoint", ""));
  await db.exec(`
    insert into auth.users values ('${UID}', 'minh.thu@example.com', '{"full_name":"Minh Thư"}');
    insert into prompts (slug, author_id, kind, title, prompt_text, lang, model, status, published_at)
    values ('pho-1', '${UID}', 'video', 'Bát phở', 'Bát phở bốc khói', 'vi', 'kling', 'published', now());
    set request.jwt.claim.sub = '${UID}';
  `);
}, 60_000);

describe("supabase migrations", () => {
  it("creates a profile with a handle for each new auth user", async () => {
    const { rows } = await db.query<{ handle: string }>("select handle from profiles");
    expect(rows).toEqual([{ handle: "minhthu" }]);
  });

  it("indexes prompts without diacritics", async () => {
    const { rows } = await db.query(
      "select 1 from prompts where search_tsv @@ websearch_to_tsquery('simple', 'pho')",
    );
    expect(rows).toHaveLength(1);
  });

  it("toggles likes and keeps the counter", async () => {
    const { rows } = await db.query<{ id: string }>("select id from prompts");
    const id = rows[0]!.id;
    const like = async () =>
      (await db.query<{ r: unknown }>("select toggle_like($1, 3000) r", [id])).rows[0]!.r;
    expect(await like()).toEqual({ liked: true, likeCount: 1 });
    expect(await like()).toEqual({ liked: false, likeCount: 0 });
  });

  it("keeps the Credit ledger append-only", async () => {
    await db.exec(`insert into credit_ledger (user_id, amount, type, status, idempotency_key) values
      ('${UID}', 20, 'reward', 'available', 'reward:p:50'),
      ('${UID}', 100, 'reward', 'pending', 'reward:p:200')`);
    await expect(db.exec("update credit_ledger set amount = 999")).rejects.toThrow(/immutable/);
    await expect(db.exec("delete from credit_ledger")).rejects.toThrow(/append-only/);
    await expect(
      db.exec(`insert into credit_ledger (user_id, amount, type, status, idempotency_key)
               values ('${UID}', 20, 'reward', 'pending', 'reward:p:50')`),
    ).rejects.toThrow(/duplicate key/);
    await db.exec(
      "update credit_ledger set status = 'revoked' where idempotency_key = 'reward:p:200'",
    );
    const { rows } = await db.query("select available, pending from credit_balances");
    expect(rows).toEqual([{ available: 20, pending: 0 }]);
  });

  it("turns on RLS for every public table", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' and not rowsecurity",
    );
    expect(rows).toEqual([]);
  });
});
