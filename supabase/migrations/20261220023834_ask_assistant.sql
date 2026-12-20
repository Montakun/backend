-- Hand-written: pgvector for the assistant's semantic search (Supabase ships it in schema extensions).
create extension if not exists vector with schema extensions;--> statement-breakpoint
CREATE TYPE "public"."ask_mode" AS ENUM('answer', 'search');--> statement-breakpoint
CREATE TYPE "public"."embedding_subject" AS ENUM('prompt', 'skill');--> statement-breakpoint
CREATE TABLE "ask_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"question" text NOT NULL,
	"question_hash" text NOT NULL,
	"lang" text NOT NULL,
	"mode" "ask_mode" NOT NULL,
	"answer" text,
	"results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model" text,
	"cached" boolean DEFAULT false NOT NULL,
	"paid" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embeddings" (
	"subject" "embedding_subject" NOT NULL,
	"subject_id" uuid NOT NULL,
	"model" text NOT NULL,
	"dims" integer NOT NULL,
	"content_hash" text NOT NULL,
	"embedding" extensions.vector NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embeddings_subject_subject_id_model_pk" PRIMARY KEY("subject","subject_id","model")
);
--> statement-breakpoint
ALTER TABLE "ask_messages" ADD CONSTRAINT "ask_messages_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ask_messages_user_idx" ON "ask_messages" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ask_messages_cache_idx" ON "ask_messages" USING btree ("question_hash","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "embeddings_model_idx" ON "embeddings" USING btree ("model","subject");--> statement-breakpoint
-- Hand-written: both tables are written only by the backend (service role). Users read their
-- own questions; embeddings are not exposed through the Data API.
alter table public.ask_messages enable row level security;--> statement-breakpoint
alter table public.embeddings enable row level security;--> statement-breakpoint
create policy ask_messages_read_own on public.ask_messages for select using (user_id = auth.uid());--> statement-breakpoint
insert into public.app_settings (key, value) values ('ask_free_daily', '10'), ('ask_cost', '1')
on conflict (key) do nothing;
