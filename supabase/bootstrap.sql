-- Bootstrap for a plain Postgres (PGlite, Docker): creates the pieces Supabase provides so the
-- migrations in supabase/migrations apply unchanged. Idempotent, and a no-op on Supabase,
-- where every object below already exists (ADR 0003).

create schema if not exists extensions;
create extension if not exists unaccent with schema extensions;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;

-- Only the columns the backend and the migrations touch; Supabase's real table has many more.
-- Guarded by to_regclass, not "if not exists": Postgres checks CREATE on the schema before it
-- looks for the table, and on Supabase the postgres role has no CREATE on schema auth.
do $$
begin
  if to_regclass('auth.users') is null then
    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb,
      created_at timestamptz not null default now()
    );
  end if;
end $$;

-- auth.uid() reads the caller's id from the same settings PostgREST sets on Supabase.
do $$
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    execute $f$
      create function auth.uid() returns uuid language sql stable as $b$
        select coalesce(
          nullif(current_setting('request.jwt.claim.sub', true), ''),
          nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
        )::uuid
      $b$
    $f$;
  end if;
end $$;

-- Where migrations applied by the backend are recorded (same table the Supabase CLI uses).
create schema if not exists supabase_migrations;
do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then
    create table supabase_migrations.schema_migrations (
      version text primary key,
      statements text[],
      name text
    );
  end if;
end $$;
