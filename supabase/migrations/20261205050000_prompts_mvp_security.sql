-- Hand-written companion to 20261205040034_prompts_mvp.sql: RLS for new tables, search over
-- tags and stored translations, settings defaults. Applied after the enum values exist.

-- RLS stays on for every table (new: uploads).
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

create policy uploads_read_own on public.uploads for select using (owner_id = auth.uid());

-- Reports: one per reporter and target (unique index in the Drizzle migration).
-- Notifications: owner reads (policy from the first hand-written migration still applies).

-- Search covers title (A), prompt (B), tags + model (C) and stored translations (D),
-- all folded with unaccent so "pho" finds "phở".
create or replace function public.prompts_search_tsv() returns trigger
language plpgsql set search_path = public, extensions as $$
declare tag_text text;
begin
  select string_agg(t.name, ' ') into tag_text
  from public.prompt_tags pt join public.tags t on t.id = pt.tag_id
  where pt.prompt_id = new.id;
  new.search_tsv :=
    setweight(to_tsvector('simple', unaccent(coalesce(new.title, ''))), 'A') ||
    setweight(to_tsvector('simple', unaccent(coalesce(new.prompt_text, ''))), 'B') ||
    setweight(to_tsvector('simple', unaccent(coalesce(tag_text, '') || ' ' || coalesce(new.model, ''))), 'C') ||
    setweight(to_tsvector('simple', unaccent(
      coalesce(new.translations -> 'en' ->> 'title', '') || ' ' ||
      coalesce(new.translations -> 'en' ->> 'prompt', '') || ' ' ||
      coalesce(new.translations -> 'vi' ->> 'title', '') || ' ' ||
      coalesce(new.translations -> 'vi' ->> 'prompt', ''))), 'D');
  return new;
end $$;

drop trigger if exists prompts_search_tsv on public.prompts;
create trigger prompts_search_tsv before insert or update of title, prompt_text, model, translations
  on public.prompts for each row execute function public.prompts_search_tsv();

-- Re-index a prompt when its tags change.
create or replace function public.prompt_tags_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  update public.prompts set title = title where id = coalesce(new.prompt_id, old.prompt_id);
  return null;
end $$;
create trigger prompt_tags_touch after insert or delete on public.prompt_tags
  for each row execute function public.prompt_tags_touch();

-- Unliking a scored like takes its weight back out of the valid like score.
create or replace function public.toggle_like(p_prompt_id uuid, p_dwell_ms int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); liked boolean; cnt int; w real;
begin
  if uid is null then raise exception 'UNAUTHENTICATED' using errcode = '28000'; end if;
  if not exists (select 1 from prompts where id = p_prompt_id and status = 'published' and deleted_at is null) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  delete from likes where user_id = uid and prompt_id = p_prompt_id returning weight into w;
  if found then
    liked := false;
    update prompts set like_count = greatest(like_count - 1, 0),
                       valid_like_score = greatest(valid_like_score - coalesce(w, 0), 0)
    where id = p_prompt_id returning like_count into cnt;
  else
    insert into likes (user_id, prompt_id, dwell_ms) values (uid, p_prompt_id, greatest(p_dwell_ms, 0));
    liked := true;
    update prompts set like_count = like_count + 1 where id = p_prompt_id returning like_count into cnt;
  end if;
  return jsonb_build_object('liked', liked, 'likeCount', cnt);
end $$;

insert into public.app_settings (key, value) values
  ('report_hide_threshold', '3'),
  ('posts_per_day', '20')
on conflict (key) do nothing;
