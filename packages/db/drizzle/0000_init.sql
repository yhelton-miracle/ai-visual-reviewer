CREATE TYPE "public"."action_decision" AS ENUM('auto', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."delivery_status" AS ENUM('pending', 'sent', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."delivery_target" AS ENUM('github', 'clickup', 'slack');--> statement-breakpoint
CREATE TYPE "public"."feature_outcome" AS ENUM('accepted', 'changes_requested', 'not_tested');--> statement-breakpoint
CREATE TYPE "public"."feature_status" AS ENUM('pending', 'briefing', 'testing', 'reviewing', 'done', 'skipped', 'not_tested');--> statement-breakpoint
CREATE TYPE "public"."feedback_kind" AS ENUM('not_implemented', 'insufficient', 'bug', 'ux', 'question', 'other');--> statement-breakpoint
CREATE TYPE "public"."feedback_source" AS ENUM('human', 'ai_suggestion');--> statement-breakpoint
CREATE TYPE "public"."feedback_state" AS ENUM('draft', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."human_verdict" AS ENUM('pass', 'fail');--> statement-breakpoint
CREATE TYPE "public"."plan_source" AS ENUM('ai', 'human');--> statement-breakpoint
CREATE TYPE "public"."risk" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('pending_preview', 'planning', 'awaiting_plan_approval', 'queued', 'running', 'paused', 'awaiting_review', 'completed', 'failed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."run_trigger" AS ENUM('webhook', 'api', 'manual');--> statement-breakpoint
CREATE TYPE "public"."scenario_status" AS ENUM('pending', 'running', 'passed', 'failed', 'blocked', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."severity" AS ENUM('blocker', 'major', 'minor');--> statement-breakpoint
CREATE TABLE "actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"tool" text NOT NULL,
	"args" jsonb NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"risk" "risk" DEFAULT 'low' NOT NULL,
	"target_label" text,
	"locator" text,
	"requires_approval" boolean DEFAULT false NOT NULL,
	"decision" "action_decision",
	"decided_by" text,
	"reject_reason" text,
	"during_takeover" boolean DEFAULT false NOT NULL,
	"ok" boolean,
	"error" text,
	"result" jsonb,
	"shot_before_key" text,
	"shot_after_key" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" uuid NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"target" "delivery_target" NOT NULL,
	"target_ref" text NOT NULL,
	"status" "delivery_status" DEFAULT 'pending' NOT NULL,
	"external_id" text,
	"external_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_url" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"actor" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "features" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"plan_feature_id" text NOT NULL,
	"ord" integer NOT NULL,
	"title" text NOT NULL,
	"status" "feature_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"outcome" "feature_outcome",
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"clickup_task_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"skip_reason" text,
	"briefing_ack_by" text,
	"briefing_ack_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"feature_id" uuid,
	"scenario_id" uuid,
	"action_id" uuid,
	"attempt" integer,
	"kind" "feedback_kind" NOT NULL,
	"severity" "severity" NOT NULL,
	"body" text NOT NULL,
	"checklist_item" text,
	"screenshot_key" text,
	"video_ts_ms" integer,
	"source" "feedback_source" DEFAULT 'human' NOT NULL,
	"state" "feedback_state" DEFAULT 'accepted' NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generated_specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scenario_id" uuid NOT NULL,
	"path" text NOT NULL,
	"code" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"verify_output" text,
	"pr_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"source" "plan_source" NOT NULL,
	"plan" jsonb NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" uuid NOT NULL,
	"name" text NOT NULL,
	"value_encrypted" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"installation_id" bigint,
	"trusted" boolean DEFAULT false NOT NULL,
	"default_config" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" uuid NOT NULL,
	"branch" text NOT NULL,
	"head_sha" text NOT NULL,
	"base_sha" text,
	"pr_number" integer,
	"preview_url" text,
	"status" "run_status" DEFAULT 'pending_preview' NOT NULL,
	"check_run_id" bigint,
	"trigger" "run_trigger" NOT NULL,
	"config" jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(10, 4) DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"feature_id" uuid,
	"attempt" integer DEFAULT 1 NOT NULL,
	"plan_scenario_id" text NOT NULL,
	"ord" integer NOT NULL,
	"title" text NOT NULL,
	"status" "scenario_status" DEFAULT 'pending' NOT NULL,
	"ai_verdict" jsonb,
	"human_verdict" "human_verdict",
	"human_note" text,
	"trace_key" text,
	"video_key" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"submitted_by" text NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"overall_comment" text,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_scenario_id_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "features" ADD CONSTRAINT "features_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_scenario_id_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."scenarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_specs" ADD CONSTRAINT "generated_specs_scenario_id_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_secrets" ADD CONSTRAINT "repo_secrets_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "actions_scenario_seq" ON "actions" USING btree ("scenario_id","seq");--> statement-breakpoint
CREATE INDEX "deliveries_submission" ON "deliveries" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "events_run_ts" ON "events" USING btree ("run_id","ts");--> statement-breakpoint
CREATE UNIQUE INDEX "features_run_plan_feature" ON "features" USING btree ("run_id","plan_feature_id");--> statement-breakpoint
CREATE INDEX "feedback_run" ON "feedback" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_run_version" ON "plans" USING btree ("run_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_secrets_repo_name" ON "repo_secrets" USING btree ("repo_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "repos_owner_name" ON "repos" USING btree ("owner","name");--> statement-breakpoint
CREATE INDEX "runs_repo_branch" ON "runs" USING btree ("repo_id","branch");--> statement-breakpoint
CREATE INDEX "runs_created" ON "runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "scenarios_run" ON "scenarios" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_run_version" ON "submissions" USING btree ("run_id","version");