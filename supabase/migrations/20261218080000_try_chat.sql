CREATE TYPE "public"."try_chat_role" AS ENUM('user', 'assistant');--> statement-breakpoint
CREATE TABLE "try_chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"role" "try_chat_role" NOT NULL,
	"text" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"image_prompt" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "try_chats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"prompt_id" uuid NOT NULL,
	"model" text NOT NULL,
	"message_limit" integer NOT NULL,
	"messages_used" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "try_chat_messages" ADD CONSTRAINT "try_chat_messages_chat_id_try_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."try_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "try_chats" ADD CONSTRAINT "try_chats_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "try_chats" ADD CONSTRAINT "try_chats_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "try_chat_messages_chat_idx" ON "try_chat_messages" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "try_chat_messages_created_idx" ON "try_chat_messages" USING btree ("role","created_at");--> statement-breakpoint
CREATE INDEX "try_chats_user_prompt_idx" ON "try_chats" USING btree ("user_id","prompt_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "try_chats_created_idx" ON "try_chats" USING btree ("created_at");--> statement-breakpoint
-- Hand-written: written only by the backend (service role); users read their own chats.
alter table public.try_chats enable row level security;--> statement-breakpoint
alter table public.try_chat_messages enable row level security;--> statement-breakpoint
create policy try_chats_read_own on public.try_chats for select using (user_id = auth.uid());--> statement-breakpoint
create policy try_chat_messages_read_own on public.try_chat_messages for select
  using (exists (select 1 from public.try_chats c where c.id = chat_id and c.user_id = auth.uid()));--> statement-breakpoint
insert into public.app_settings (key, value) values ('try_chat_messages', '10')
on conflict (key) do nothing;
