ALTER TYPE "public"."connection_kind" ADD VALUE 'claude_cli' BEFORE 'github';--> statement-breakpoint
ALTER TYPE "public"."connection_kind" ADD VALUE 'codex_cli' BEFORE 'github';--> statement-breakpoint
ALTER TYPE "public"."connection_kind" ADD VALUE 'gh_cli' BEFORE 'bitbucket';