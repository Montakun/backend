CREATE TYPE "public"."try_run_kind" AS ENUM('image', 'video');--> statement-breakpoint
CREATE TYPE "public"."try_run_status" AS ENUM('running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."verification_verdict" AS ENUM('valid', 'invalid', 'error');--> statement-breakpoint
CREATE TABLE "prompt_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prompt_id" uuid NOT NULL,
	"requested_by" uuid,
	"verdict" "verification_verdict" NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"model" text NOT NULL,
	"prompt_updated_at" timestamp with time zone NOT NULL,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "try_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"prompt_id" uuid NOT NULL,
	"kind" "try_run_kind" NOT NULL,
	"status" "try_run_status" DEFAULT 'running' NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"provider_job_id" text,
	"result_url" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "prompt_verifications" ADD CONSTRAINT "prompt_verifications_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_verifications" ADD CONSTRAINT "prompt_verifications_requested_by_profiles_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "try_runs" ADD CONSTRAINT "try_runs_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "try_runs" ADD CONSTRAINT "try_runs_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prompt_verifications_prompt_idx" ON "prompt_verifications" USING btree ("prompt_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "try_runs_user_idx" ON "try_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "try_runs_created_idx" ON "try_runs" USING btree ("created_at");