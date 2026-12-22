CREATE TYPE "public"."feedback_kind" AS ENUM('bug', 'idea', 'other');--> statement-breakpoint
CREATE TYPE "public"."feedback_status" AS ENUM('new', 'done', 'flagged');--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "feedback_kind" NOT NULL,
	"message" text NOT NULL,
	"page" text,
	"status" "feedback_status" DEFAULT 'new' NOT NULL,
	"checked_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_status_idx" ON "feedback" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "feedback_unsent_idx" ON "feedback" USING btree ("created_at") WHERE "feedback"."emailed_at" is null and "feedback"."status" = 'new';--> statement-breakpoint
-- Hand-written: read and written only by the backend, never through the Supabase Data API.
alter table public.feedback enable row level security;--> statement-breakpoint
revoke all on table public.feedback from anon, authenticated;
