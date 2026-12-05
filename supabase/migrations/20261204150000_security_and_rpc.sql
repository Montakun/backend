-- Hand-written companion to the Drizzle migration: RLS, column grants, triggers, RPCs, views.
-- Tables come from backend/src/db/schema (drizzle-kit generate). Keep this file in sync when tables change.

create extension if not exists unaccent with schema extensions;

-- ---------------------------------------------------------------------------
-- Row Level Security: on for every table. No policy = clients cannot touch it
-- (service role bypasses RLS and is used only on the server).
-- ---------------------------------------------------------------------------
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

-- ---------- profiles: public card, private email ----------
revoke select on public.profiles from anon, authenticated;
grant select (id, handle, display_name, avatar_url, cover_url, bio, links, badges, verified_at, created_at)
  on public.profiles to anon, authenticated;
revoke update on public.profiles from authenticated;
grant update (handle, display_name, avatar_url, cover_url, bio, links, locale) on public.profiles to authenticated;

create policy profiles_read on public.profiles for select using (status = 'active' or id = auth.uid());
create policy profiles_update_self on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

-- New auth user -> profile row with a unique handle derived from the email.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; candidate text; n int := 0;
begin
  base := lower(regexp_replace(split_part(coalesce(new.email, 'user'), '@', 1), '[^a-z0-9_]', '', 'g'));
  if length(base) < 3 then base := base || 'user'; end if;
  base := left(base, 24);
  candidate := base;
  while exists (select 1 from public.profiles where lower(handle) = candidate) loop
    n := n + 1; candidate := base || n::text;
  end loop;
  insert into public.profiles (id, email, handle, display_name, avatar_url)
  values (new.id, coalesce(new.email, ''), candidate,
          coalesce(new.raw_user_meta_data->>'full_name', candidate),
          new.raw_user_meta_data->>'avatar_url');
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- prompts ----------
revoke insert, update on public.prompts from anon, authenticated;
grant insert (slug, author_id, kind, title, prompt_text, negative_prompt, lang, model, params, license, remix_of, status)
  on public.prompts to authenticated;
-- Authors edit content only; status, counters and scores change through moderation / jobs.
grant update (title, prompt_text, negative_prompt, lang, model, params, license, deleted_at)
  on public.prompts to authenticated;

create policy prompts_read on public.prompts for select
  using ((status = 'published' and deleted_at is null) or author_id = auth.uid());
create policy prompts_insert_own on public.prompts for insert
  with check (author_id = auth.uid() and status in ('draft', 'pending_review'));
create policy prompts_update_own on public.prompts for update
  using (author_id = auth.uid()) with check (author_id = auth.uid());

create or replace function public.prompts_search_tsv() returns trigger
language plpgsql set search_path = public, extensions as $$
begin
  new.search_tsv :=
    setweight(to_tsvector('simple', unaccent(coalesce(new.title, ''))), 'A') ||
    setweight(to_tsvector('simple', unaccent(coalesce(new.prompt_text, ''))), 'B') ||
    setweight(to_tsvector('simple', unaccent(coalesce(new.model, ''))), 'C');
  return new;
end $$;
create trigger prompts_search_tsv before insert or update of title, prompt_text, model
  on public.prompts for each row execute function public.prompts_search_tsv();

-- ---------- prompt media, skills, tags ----------
create policy prompt_media_read on public.prompt_media for select
  using (exists (select 1 from public.prompts p where p.id = prompt_id));
create policy prompt_media_write_own on public.prompt_media for all
  using (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()))
  with check (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()));

create policy skills_read on public.skills for select using (true);
create policy skills_insert on public.skills for insert to authenticated with check (created_by = auth.uid());
create policy tags_read on public.tags for select using (true);
create policy prompt_skills_read on public.prompt_skills for select using (true);
create policy prompt_tags_read on public.prompt_tags for select using (true);
create policy prompt_skills_own on public.prompt_skills for all to authenticated
  using (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()))
  with check (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()));
create policy prompt_tags_own on public.prompt_tags for all to authenticated
  using (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()))
  with check (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()));

-- ---------- likes: read your own; write only through toggle_like ----------
create policy likes_read_own on public.likes for select using (user_id = auth.uid());

create or replace function public.toggle_like(p_prompt_id uuid, p_dwell_ms int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); liked boolean; cnt int;
begin
  if uid is null then raise exception 'UNAUTHENTICATED' using errcode = '28000'; end if;
  if not exists (select 1 from prompts where id = p_prompt_id and status = 'published' and deleted_at is null) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  delete from likes where user_id = uid and prompt_id = p_prompt_id;
  if found then
    liked := false;
    update prompts set like_count = greatest(like_count - 1, 0) where id = p_prompt_id returning like_count into cnt;
  else
    -- weight stays null until the scoring job runs (Cách tính §9)
    insert into likes (user_id, prompt_id, dwell_ms) values (uid, p_prompt_id, greatest(p_dwell_ms, 0));
    liked := true;
    update prompts set like_count = like_count + 1 where id = p_prompt_id returning like_count into cnt;
  end if;
  return jsonb_build_object('liked', liked, 'likeCount', cnt);
end $$;
revoke all on function public.toggle_like(uuid, int) from public, anon;
grant execute on function public.toggle_like(uuid, int) to authenticated;

create or replace function public.record_copy(p_prompt_id uuid) returns void
language sql security definer set search_path = public as $$
  update prompts set copy_count = copy_count + 1
  where id = p_prompt_id and status = 'published' and deleted_at is null;
$$;
grant execute on function public.record_copy(uuid) to anon, authenticated;

create or replace function public.latest_ticket_serial() returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(max(serial), 0) from prompts where status = 'published';
$$;
grant execute on function public.latest_ticket_serial() to anon, authenticated;

-- ---------- saves, follows, comments, notifications, reports ----------
create policy saves_own on public.saves for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy follows_read on public.follows for select using (true);
create policy follows_own on public.follows for insert with check (follower_id = auth.uid());
create policy follows_delete_own on public.follows for delete using (follower_id = auth.uid());

create policy comments_read on public.comments for select
  using ((not hidden and deleted_at is null and exists (select 1 from public.prompts p where p.id = prompt_id))
         or author_id = auth.uid());
create policy comments_insert_own on public.comments for insert
  with check (author_id = auth.uid() and char_length(body) between 1 and 2000);
create policy comments_update_own on public.comments for update
  using (author_id = auth.uid()) with check (author_id = auth.uid());

create policy notifications_own on public.notifications for select using (user_id = auth.uid());
create policy notifications_mark_read on public.notifications for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy reports_insert_own on public.reports for insert with check (reporter_id = auth.uid());
create policy reports_read_own on public.reports for select using (reporter_id = auth.uid());

-- ---------- Credit ledger: owner reads, nobody but the service role writes ----------
create policy credit_ledger_read_own on public.credit_ledger for select using (user_id = auth.uid());

-- Append-only: amount, user and type never change; rows are never deleted.
create or replace function public.credit_ledger_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'credit_ledger is append-only';
  end if;
  if new.amount <> old.amount or new.user_id <> old.user_id or new.type <> old.type
     or new.idempotency_key <> old.idempotency_key then
    raise exception 'credit_ledger rows are immutable except status';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger credit_ledger_guard before update or delete on public.credit_ledger
  for each row execute function public.credit_ledger_guard();

-- Balances (CSDL §20). security_invoker so RLS limits it to the caller's own rows.
create or replace view public.credit_balances with (security_invoker = true) as
  select user_id,
         coalesce(sum(amount) filter (where status = 'available'), 0)::int as available,
         coalesce(sum(amount) filter (where status = 'pending'), 0)::int as pending
  from public.credit_ledger
  group by user_id;
revoke all on public.credit_balances from anon;
grant select on public.credit_balances to authenticated;

-- ---------- Montaku Video (owner-only rows; jobs are written by the server) ----------
create policy teams_read_member on public.teams for select
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.team_id = teams.id));
create policy projects_own on public.projects for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy assets_own on public.assets for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy generation_jobs_read_own on public.generation_jobs for select using (owner_id = auth.uid());
create policy export_logs_insert_own on public.export_logs for insert with check (owner_id = auth.uid());

-- ---------- updated_at ----------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
do $$
declare t text;
begin
  foreach t in array array['profiles','prompts','prompt_media','skills','comments','reports','projects','assets','generation_jobs','teams','app_settings','provider_config'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', t || '_updated_at', t);
  end loop;
end $$;

-- ---------- defaults the admin page edits later (SRS "14" §2) ----------
insert into public.app_settings (key, value) values
  ('like_milestones', '[{"validLikes":50,"credit":20},{"validLikes":200,"credit":100},{"validLikes":1000,"credit":500}]'),
  ('credit_hold_days', '14'),
  ('credit_user_monthly_cap', '1000'),
  ('credit_global_monthly_budget', '50000'),
  ('like_min_account_age_days', '7'),
  ('user_daily_quota', '10'),
  ('team_daily_quota', '30'),
  ('budget_usd', '20')
on conflict (key) do nothing;

insert into public.provider_config (name, enabled, is_default) values ('mock', true, true)
on conflict (name) do nothing;
