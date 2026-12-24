CREATE TYPE "public"."trial_source" AS ENUM('member', 'site');--> statement-breakpoint
CREATE TYPE "public"."trial_verdict" AS ENUM('works', 'outdated');--> statement-breakpoint
CREATE TABLE "prompt_trials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prompt_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source" "trial_source" NOT NULL,
	"verdict" "trial_verdict",
	"model" text NOT NULL,
	"tried_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prompt_trials" ADD CONSTRAINT "prompt_trials_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_trials" ADD CONSTRAINT "prompt_trials_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_trials_once_key" ON "prompt_trials" USING btree ("prompt_id","user_id","source");--> statement-breakpoint
CREATE INDEX "prompt_trials_latest_idx" ON "prompt_trials" USING btree ("prompt_id","tried_at" DESC NULLS LAST);--> statement-breakpoint
-- Hand-written: read and written only by the backend, never through the Supabase Data API.
alter table public.prompt_trials enable row level security;--> statement-breakpoint
revoke all on table public.prompt_trials from anon, authenticated;--> statement-breakpoint
-- Runs on the site before this table existed, only where we know the shared prompt itself was run
-- and by which model: finished try-runs, and chats on app/agent prompts that the model read whole.
-- Image chats are left out: whether the picture was drawn was never stored. Mock runs are not runs.
insert into public.prompt_trials (prompt_id, user_id, source, model, tried_at)
select distinct on (prompt_id, user_id) prompt_id, user_id, 'site', model, tried_at
from (
  select r.prompt_id, r.user_id, r.model, coalesce(r.finished_at, r.created_at) as tried_at
  from public.try_runs r
  where r.status = 'done' and r.provider <> 'mock'
  union all
  select c.prompt_id, c.user_id, c.model, m.created_at
  from public.try_chats c
  join public.try_chat_messages m on m.chat_id = c.id and m.role = 'assistant'
  join public.prompts p on p.id = c.prompt_id
  where c.model like '@cf/%' and p.kind in ('app', 'agent') and length(p.prompt_text) <= 6000
) runs
order by prompt_id, user_id, tried_at desc;
