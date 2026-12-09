-- Hand-written companion to 20261209155038_tryrun_verify.sql.
-- try_runs and prompt_verifications are written only by the backend (service role).
-- Users read their own runs; authors read the checks of their own prompts.
alter table public.try_runs enable row level security;
alter table public.prompt_verifications enable row level security;

create policy try_runs_read_own on public.try_runs for select using (user_id = auth.uid());
create policy prompt_verifications_read_author on public.prompt_verifications for select
  using (exists (select 1 from public.prompts p where p.id = prompt_id and p.author_id = auth.uid()));
