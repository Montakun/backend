import { beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite, type Database } from "./client";
import { applyMigrations, supabaseDir } from "./migrate";
import { createTestDb } from "../test/db";

/**
 * Applies supabase/bootstrap.sql and every file in supabase/migrations to an in-memory
 * Postgres (PGlite), then checks the rules that protect money-like data.
 * No Docker or Supabase project needed, so it runs in CI.
 */
const UID = "11111111-1111-1111-1111-111111111111";
let database: Database;
const db = {
  query: <T>(q: string, p?: unknown[]) => database.query<T>(q, p).then((rows) => ({ rows })),
  exec: (q: string) => database.exec(q),
};

beforeAll(async () => {
  database = await createTestDb({ seed: false });
  await db.exec(`
    insert into auth.users (id, email, raw_user_meta_data) values ('${UID}', 'thu.nguyen.1990@example.com', '{"full_name":"Minh Thư"}');
    insert into prompts (slug, author_id, kind, title, prompt_text, lang, model, status, published_at)
    values ('pho-1', '${UID}', 'video', 'Bát phở', 'Bát phở bốc khói', 'vi', 'kling', 'published', now());
    set request.jwt.claim.sub = '${UID}';
  `);
}, 60_000);

describe("supabase migrations", () => {
  it("creates a profile with a handle from the name, never from the email", async () => {
    const { rows } = await db.query<{ handle: string }>("select handle from profiles");
    expect(rows).toEqual([{ handle: "minhthu" }]);
  });

  it("gives browsers no direct access to data or functions", async () => {
    const { rows } = await db.query<{ what: string }>(`
      select table_name || ':' || privilege_type as what from information_schema.role_table_grants
        where table_schema = 'public' and grantee in ('anon', 'authenticated')
      union all
      select table_name || '.' || column_name || ':' || privilege_type
        from information_schema.role_column_grants
        where table_schema = 'public' and grantee in ('anon', 'authenticated')
      union all
      select p.proname || '()' from pg_proc p, unnest(array['anon', 'authenticated']) r
        where p.pronamespace = 'public'::regnamespace and has_function_privilege(r, p.oid, 'execute')`);
    expect(rows).toEqual([]);

    await db.exec("begin; set local role authenticated");
    await expect(
      db.exec(`insert into prompts (slug, author_id, kind, title, prompt_text, lang, model, status)
        values ('spam', '${UID}', 'image', 'x', 'buy now', 'en', 'x', 'pending_review')`),
    ).rejects.toThrow(/permission denied/);
    await db.exec("rollback");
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
    expect(rows).toEqual([{ available: 23, pending: 0 }]); // 20 + 3 signup Credit
  });

  it("re-indexes a prompt when its tags change", async () => {
    await db.exec(`insert into tags (name) values ('noodle-soup');
      insert into prompt_tags (prompt_id, tag_id) select p.id, t.id from prompts p, tags t;`);
    const { rows } = await db.query(
      "select 1 from prompts where search_tsv @@ to_tsquery('simple', 'noodle:*')",
    );
    expect(rows).toHaveLength(1);
  });

  it("is idempotent: a second run applies nothing", async () => {
    const { applyMigrations } = await import("./migrate");
    expect(await applyMigrations(database)).toEqual([]);
  });

  it("turns on RLS for every public table", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' and not rowsecurity",
    );
    expect(rows).toEqual([]);
  });
});

describe("purpose lines for the posts already online", () => {
  it("fills empty ones without touching updated_at, and gives crawled skills a description", async () => {
    const lines = readFileSync(
      join(supabaseDir(), "migrations", "20261224100000_card_purpose_lines.sql"),
      "utf8",
    );
    const listed = "3cc582d9-7593-4a75-9027-e3e874e996c1"; // the PDF skill
    const kept = "0b6465a0-6437-4c02-a4eb-9a96148c0103"; // the Word skill, whose author already wrote a line
    const url = "https://github.com/example/skills/blob/main/pdf/SKILL.md";
    await db.exec(`
      insert into prompts (id, slug, author_id, kind, title, prompt_text, lang, model, status, source_url, params, purpose, updated_at)
      values
        ('${listed}', 'pdf', '${UID}', 'agent', 'Pdf', 'x', 'en', 'claude', 'published', '${url}', '{"description":"Read and fill PDF files."}', '{}', '2026-12-01'),
        ('${kept}', 'docx', '${UID}', 'agent', 'Docx', 'x', 'en', 'claude', 'published', null, '{}', '{"en":"Mine"}', '2026-12-01');
      insert into skills (id, slug, name, kind, url) values ('00000000-0000-4000-a000-000000000901', 'pdf', 'pdf', 'skill_md', '${url}');
      insert into prompt_skills (prompt_id, skill_id) values ('${listed}', '00000000-0000-4000-a000-000000000901');
    `);
    await db.exec(lines);
    const { rows } = await db.query(
      `select slug, purpose, updated_at = '2026-12-01' as same from prompts where id in ('${listed}', '${kept}') order by slug`,
    );
    expect(rows).toEqual([
      { slug: "docx", purpose: { en: "Mine" }, same: true },
      {
        slug: "pdf",
        purpose: {
          en: "Read, create, fill in and merge PDF files",
          vi: "Đọc, tạo, điền và ghép file PDF",
        },
        same: true,
      },
    ]);
    const { rows: skills } = await db.query("select description from skills where slug = 'pdf'");
    expect(skills).toEqual([{ description: "Read and fill PDF files." }]);

    // The trigger is back on.
    await db.exec(`update prompts set title = 'PDF' where id = '${listed}'`);
    const { rows: after } = await db.query(
      `select updated_at > '2026-12-02' as moved from prompts where id = '${listed}'`,
    );
    expect(after).toEqual([{ moved: true }]);
  });
});

describe("purpose lines for the posts of 24 and 25 December", () => {
  it("fills an empty line and keeps one that is already there", async () => {
    const lines = readFileSync(
      join(supabaseDir(), "migrations", "20261225084000_card_purpose_lines_2.sql"),
      "utf8",
    );
    const empty = "7cd56d36-8d48-48ce-9860-10c8fe28204e"; // the Excel skill
    const kept = "23bc4b63-cb35-4be9-b18b-1161c9d19e6c"; // the GitHub skill
    await db.exec(`
      insert into prompts (id, slug, author_id, kind, title, prompt_text, lang, model, status, purpose)
      values
        ('${empty}', 'xlsx-2', '${UID}', 'agent', 'Xlsx', 'x', 'en', 'claude', 'published', '{}'),
        ('${kept}', 'github-2', '${UID}', 'agent', 'Github', 'x', 'en', 'claude', 'published', '{"en":"Mine"}');
    `);
    await db.exec(lines);
    const { rows } = await db.query(
      `select slug, purpose from prompts where id in ('${empty}', '${kept}') order by slug`,
    );
    expect(rows).toEqual([
      { slug: "github-2", purpose: { en: "Mine" } },
      {
        slug: "xlsx-2",
        purpose: {
          en: "Create and edit Excel files with working formulas and charts",
          vi: "Tạo và sửa file Excel có công thức và biểu đồ chạy được",
        },
      },
    ]);
  });
});

describe("migration runner", () => {
  it("commits a migration and its record together: a failing file leaves nothing behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "montakun-migrations-"));
    mkdirSync(join(dir, "migrations"));
    copyFileSync(join(supabaseDir(), "bootstrap.sql"), join(dir, "bootstrap.sql"));
    writeFileSync(join(dir, "migrations", "20990101000000_ok.sql"), "create table ok_t (id int);");
    writeFileSync(
      join(dir, "migrations", "20990102000000_broken.sql"),
      "create table half_t (id int);\n--> statement-breakpoint\nselect * from no_such_table;",
    );
    const fresh = await openPglite();
    try {
      await expect(applyMigrations(fresh, dir)).rejects.toThrow(/20990102000000_broken/);
      const recorded = await fresh.query<{ version: string }>(
        "select version from supabase_migrations.schema_migrations order by version",
      );
      expect(recorded.map((r) => r.version)).toEqual(["20990101000000"]);
      const tables = await fresh.query<{ t: string | null }>(
        "select to_regclass('ok_t')::text as t union all select to_regclass('half_t')::text",
      );
      expect(tables.map((r) => r.t)).toEqual(["ok_t", null]);
    } finally {
      await fresh.close();
    }
  }, 30_000);

  it("strips Vietnamese diacritics, adds a random suffix when taken, and falls back to user", async () => {
    await db.exec(`
      insert into auth.users (id, email, raw_user_meta_data) values
        ('00000000-0000-4000-a000-000000000801', 'p1@example.com', '{"full_name":"Phúc Trần Đức"}'),
        ('00000000-0000-4000-a000-000000000802', 'p2@example.com', '{"full_name":"Phúc Trần Đức"}'),
        ('00000000-0000-4000-a000-000000000803', 'secret.gmail.name@example.com', '{}');
    `);
    const { rows } = await db.query<{ email: string; handle: string }>(
      "select email, handle from profiles where email like 'p%' or email like 'secret%' order by email",
    );
    expect(rows[0]!.handle).toBe("phuctranduc");
    expect(rows[1]!.handle).toMatch(/^phuctranduc\d{4}$/);
    expect(rows[2]!.handle).toBe("user");
  });
});

it("says what it takes to use the posts already online, unless their author has", async () => {
  const lines = readFileSync(
    join(supabaseDir(), "migrations", "20261228083000_prompt_needs_backfill.sql"),
    "utf8",
  );
  const [key, chat] = ["key", "chat"].map(
    (n) => new RegExp(`needs = '${n}'[^']*'([0-9a-f-]{36})'`).exec(lines)![1]!,
  );
  await db.exec(`
    insert into prompts (id, slug, author_id, kind, title, prompt_text, lang, model, status, needs, updated_at)
    values
      ('${key}', 'needs-key', '${UID}', 'agent', 'A', 'x', 'en', 'claude', 'published', null, '2026-12-01'),
      ('${chat}', 'needs-chosen', '${UID}', 'agent', 'B', 'x', 'en', 'claude', 'published', 'tool', '2026-12-01');
  `);
  await db.exec(lines);
  const { rows } = await db.query(
    `select slug, needs, updated_at = '2026-12-01' as same from prompts where slug like 'needs-%' order by slug`,
  );
  expect(rows).toEqual([
    { slug: "needs-chosen", needs: "tool", same: true },
    { slug: "needs-key", needs: "key", same: true },
  ]);
});
