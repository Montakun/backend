ALTER TYPE "public"."report_target" ADD VALUE 'article';--> statement-breakpoint
CREATE TABLE "articles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"author_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"lang" "prompt_lang" NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "prompt_status" NOT NULL,
	"moderation_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"check_result" jsonb,
	"checked_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "articles_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_author_id_profiles_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "articles_feed_idx" ON "articles" USING btree ("status","published_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "articles_author_idx" ON "articles" USING btree ("author_id","created_at" DESC NULLS LAST);--> statement-breakpoint
-- Hand-written: read and written only by the backend, never through the Supabase Data API.
alter table public.articles enable row level security;--> statement-breakpoint
revoke all on table public.articles from anon, authenticated;
