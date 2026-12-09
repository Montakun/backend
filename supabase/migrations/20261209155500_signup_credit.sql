-- Backlog 2026-12-07 item 2: every account starts with enough Credit for exactly 3 try-runs.
-- Credit stays internal: never converted to money, transferred or withdrawn.

insert into public.app_settings (key, value) values
  ('signup_credit', '3'),
  ('try_run_cost', '1'),
  ('share_reward_credit', '1'),
  ('share_reward_daily_cap', '3')
on conflict (key) do nothing;

-- New profile -> one 'grant' row. The idempotency key makes it once per account, whichever
-- path created the profile (Supabase Auth trigger, the server fallback, the seed). It is
-- dated at the signup so the wallet lists it first in time.
create or replace function public.grant_signup_credit() returns trigger
language plpgsql security definer set search_path = public as $$
declare amount int;
begin
  select coalesce((select (value #>> '{}')::int from app_settings where key = 'signup_credit'), 3)
    into amount;
  if amount > 0 then
    insert into credit_ledger (user_id, amount, type, status, idempotency_key, source,
                               created_at, updated_at)
    values (new.id, amount, 'grant', 'available', 'signup:' || new.id::text,
            jsonb_build_object('kind', 'signup', 'reason', 'Signup try-runs'),
            new.created_at, new.created_at)
    on conflict (idempotency_key) do nothing;
  end if;
  return new;
end $$;

create trigger on_profile_created_grant_credit after insert on public.profiles
  for each row execute function public.grant_signup_credit();

-- Accounts made before this migration get the same start.
insert into public.credit_ledger (user_id, amount, type, status, idempotency_key, source,
                                  created_at, updated_at)
select p.id, 3, 'grant', 'available', 'signup:' || p.id::text,
       jsonb_build_object('kind', 'signup', 'reason', 'Signup try-runs'),
       p.created_at, p.created_at
from public.profiles p
where p.status <> 'deleted'
on conflict (idempotency_key) do nothing;
