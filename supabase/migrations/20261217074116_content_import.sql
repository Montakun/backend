ALTER TABLE "prompts" ADD COLUMN "source_platform" text;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "source_author" text;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "source_posted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "content_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "prompts_source_url_key" ON "prompts" USING btree ("source_url") WHERE "prompts"."source_url" is not null;--> statement-breakpoint
CREATE INDEX "prompts_content_hash_idx" ON "prompts" USING btree ("content_hash");