CREATE TYPE "public"."upload_purpose" AS ENUM('prompt-media', 'avatar', 'cover', 'skill-file');--> statement-breakpoint
CREATE TYPE "public"."upload_status" AS ENUM('pending', 'uploaded');--> statement-breakpoint
ALTER TYPE "public"."account_status" ADD VALUE 'banned';--> statement-breakpoint
ALTER TYPE "public"."account_status" ADD VALUE 'deleted';--> statement-breakpoint
ALTER TYPE "public"."skill_kind" ADD VALUE 'other';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'restore';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'unban';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'flag';--> statement-breakpoint
ALTER TYPE "public"."report_reason" ADD VALUE 'copyright' BEFORE 'other';--> statement-breakpoint
CREATE TABLE "uploads" (
	"key" text PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"purpose" "upload_purpose" NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"file_name" text NOT NULL,
	"status" "upload_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "prompt_media" ADD COLUMN "mime" text;--> statement-breakpoint
ALTER TABLE "prompt_media" ADD COLUMN "poster_key" text;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "seed" bigint;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "comment_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "save_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "moderation_flags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "meta" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "actor_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "prompt_id" uuid;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploads_owner_idx" ON "uploads" USING btree ("owner_id","created_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_profiles_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prompts_submitted_idx" ON "prompts" USING btree ("author_id","submitted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reports_once_key" ON "reports" USING btree ("reporter_id","target_type","target_id");