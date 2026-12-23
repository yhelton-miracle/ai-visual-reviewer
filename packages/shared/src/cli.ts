// Phase 9.8: environment for CLI children (claude, codex, gh). Pure, so it stays browser-safe.

/** Our own settings: never handed to a CLI child. */
const DROP =
  /^(DATABASE_URL|S3_.*|JWT_SECRET|INTERNAL_API_SECRET|WORKER_SHARED_SECRET|SECRETS_ENCRYPTION_KEY|AUTH_SECRET|GITHUB_PRIVATE_KEY|GITHUB_WEBHOOK_SECRET|GITHUB_CLIENT_SECRET|GOOGLE_CLIENT_SECRET|SLACK_.*|CLICKUP_.*|LLM_SCRIPT|DEV_.*)$/;
/**
 * Credentials that would make a CLI bill an API key or another account instead of the user's own sign-in
 * (e.g. `claude` prefers ANTHROPIC_API_KEY over the claude.ai login; `gh` prefers GH_TOKEN).
 */
const ACCOUNT_OVERRIDES =
  /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|GH_TOKEN|GITHUB_TOKEN)$/;

export function cliEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || DROP.test(k) || ACCOUNT_OVERRIDES.test(k)) continue;
    out[k] = v;
  }
  out.NO_COLOR = '1';
  return out;
}
