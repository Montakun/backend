-- Public handles (/u/<handle>) no longer come from the email address: a Gmail address would
-- otherwise be readable from every profile URL. The handle is built from the display name
-- (Google "full_name"), without diacritics: "Phúc Trần" -> "phuctran". No usable name -> "user".
-- A taken handle gets a random 4-digit suffix, so handles do not reveal sign-up order.
-- The backend mirror is handleFrom() in src/modules/accounts/service.ts.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare base text; candidate text;
begin
  base := lower(regexp_replace(
    unaccent(replace(replace(coalesce(nullif(new.raw_user_meta_data->>'full_name', ''),
                                      new.raw_user_meta_data->>'name', ''), 'đ', 'd'), 'Đ', 'D')),
    '[^a-zA-Z0-9_]', '', 'g'));
  if length(base) < 3 then base := 'user'; end if;
  base := left(base, 20);
  candidate := base;
  while exists (select 1 from public.profiles where lower(handle) = candidate) loop
    candidate := base || (1000 + floor(random() * 9000))::int::text;
  end loop;
  insert into public.profiles (id, email, handle, display_name, avatar_url)
  values (new.id, coalesce(new.email, ''), candidate,
          coalesce(nullif(new.raw_user_meta_data->>'full_name', ''),
                   nullif(new.raw_user_meta_data->>'name', ''), candidate),
          new.raw_user_meta_data->>'avatar_url');
  return new;
end $$;
