-- The browser talks to Supabase for sign-in only; every read and write of data goes through the
-- backend, which checks, limits and moderates it. The grants of the first migrations let any
-- signed-in account go around all of that through Supabase's REST API with the public anon key:
-- insert or rewrite prompts without the spam check, or add likes and copies from a script.
-- Take them all back. The backend connects as the owner of the tables and is not affected, and
-- triggers (such as the one that creates profiles) run without an EXECUTE grant.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

do $$
declare f record;
begin
  -- Our own functions only, not those of extensions.
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and pg_get_userbyid(p.proowner) = current_user
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- The same for anything created later.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
