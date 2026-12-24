import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();

const common = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DATABASE_URL: z.string().url(),
};

/**
 * Phase 9.6 safety switches. Unset means "allowed outside production", so local dev and CI keep working
 * against localhost previews, while a production deployment is locked down unless the operator opts in.
 */
const safety = {
  /** Allow preview URLs on private/loopback/metadata addresses (SSRF guard off). */
  ALLOW_PRIVATE_PREVIEW_URLS: bool,
  /**
   * Phase 9.8: allow connections that use CLI accounts signed in on this machine (Claude Code, Codex, gh).
   * Personal subscriptions: only for a self-hosted instance used by the subscription's owner.
   */
  ALLOW_LOCAL_CLI_PROVIDERS: bool,
  /**
   * Phase 10: allow app targets (Android/iOS/macOS): builds repo code and drives devices on this machine.
   */
  ALLOW_APP_TARGETS: bool,
};

/** Resolves a phase 9.6 switch: an explicit value wins, otherwise on outside production. */
export function allowedUnlessProduction(flag: boolean | undefined, nodeEnv: string): boolean {
  return flag ?? nodeEnv !== 'production';
}

const s3 = {
  S3_ENDPOINT: z.string().url(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
};

const github = {
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_PRIVATE_KEY: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
};

export const OrchestratorEnv = z.object({
  ...common,
  ...s3,
  ...github,
  PORT: z.coerce.number().default(4100),
  HOST: z.string().default('0.0.0.0'),
  JWT_SECRET: z.string().min(32),
  SECRETS_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be 32 bytes hex'),
  ORCHESTRATOR_URL: z.string().url(),
  DASHBOARD_URL: z.string().url(),
  /** Shared secret the dashboard server uses to call the orchestrator on behalf of a signed-in user. */
  INTERNAL_API_SECRET: z.string().min(32),
  /** Signs worker WebSocket tokens (workers and orchestrator share it). */
  WORKER_SHARED_SECRET: z.string().min(32),
  SLACK_BOT_TOKEN: z.string().optional(),
  SLACK_API_BASE: z.string().url().default('https://slack.com/api'),
  CLICKUP_API_TOKEN: z.string().optional(),
  CLICKUP_API_BASE: z.string().url().default('https://api.clickup.com/api/v2'),
  GITHUB_API_BASE: z.string().url().default('https://api.github.com'),
  PRODUCTION_URL_DENYLIST: z.string().default(''),
  ARTIFACT_RETENTION_DAYS: z.coerce.number().default(30),
  RUN_DEV_SEED: bool,
  /**
   * Phase 9.2: let workspace repos without their own connection use the server's SLACK_BOT_TOKEN /
   * CLICKUP_API_TOKEN / ANTHROPIC_API_KEY. Off by default: on a public instance it would spend your tokens.
   */
  PLATFORM_FALLBACK_CREDENTIALS: bool,
  /** Phase 9.2 OAuth apps (each flow is enabled when its client id + secret are set). */
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  CLICKUP_CLIENT_ID: z.string().optional(),
  CLICKUP_CLIENT_SECRET: z.string().optional(),
  ...safety,
  /** Phase 9.6 quotas per workspace (0 = unlimited). */
  MAX_ACTIVE_RUNS_PER_WORKSPACE: z.coerce.number().int().min(0).default(3),
  MAX_RUNS_PER_DAY_PER_WORKSPACE: z.coerce.number().int().min(0).default(50),
});
export type OrchestratorEnv = z.infer<typeof OrchestratorEnv>;

export const WorkerEnv = z.object({
  ...common,
  ...s3,
  ...github,
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Phase 9.5: lend the env key to workspace repos without an AI connection (off by default). */
  PLATFORM_FALLBACK_CREDENTIALS: bool,
  PLANNER_MODEL: z.string().default('claude-opus-5-5'),
  EXECUTOR_MODEL: z.string().default('claude-sonnet-5-5'),
  ORCHESTRATOR_URL: z.string().url(),
  WORKER_SHARED_SECRET: z.string().min(32),
  SECRETS_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/),
  HEADLESS: bool,
  GITHUB_API_BASE: z.string().url().default('https://api.github.com'),
  WORKER_PORT: z.coerce.number().default(4200),
  DASHBOARD_URL: z.string().url().default('http://localhost:5180'),
  ...safety,
  /**
   * Run repositories' `auth.setupScript` (trusted repos only). The script is repository code: it runs in a
   * child process with a clean environment, but on a shared public instance keep this off or isolate
   * workers (container per job, no network route to internal services).
   */
  ALLOW_SETUP_SCRIPTS: bool,
  /** Dev/CI: replay a scripted LLM file instead of calling the API. */
  LLM_SCRIPT: z.string().optional(),
  /** Dev only (ignored in production): auth setup script for `local/*` dev-run repos when verifying specs. */
  DEV_SETUP_SCRIPT: z.string().optional(),
});
export type WorkerEnv = z.infer<typeof WorkerEnv>;

export const DashboardEnv = z.object({
  ORCHESTRATOR_URL: z.string().url(),
  PUBLIC_ORCHESTRATOR_WS_URL: z.string().optional(),
  INTERNAL_API_SECRET: z.string().min(32),
  AUTH_SECRET: z.string().min(16),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  /** Dev only: sign in without GitHub as this login, with write access. */
  DEV_LOGIN: z.string().optional(),
});
export type DashboardEnv = z.infer<typeof DashboardEnv>;

export class EnvError extends Error {}

export function loadEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const r = schema.safeParse(source);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new EnvError(`Invalid environment:\n${lines.join('\n')}`);
  }
  return r.data;
}
