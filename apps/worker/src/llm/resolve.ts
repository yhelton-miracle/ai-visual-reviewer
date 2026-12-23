// Phase 9.5: which model, with whose key, for this run.
import { resolveCredential, type Db, type RepoRow } from '@air/db';
import { AI_PROVIDERS, type AiProviderKind } from '@air/shared';
import { AnthropicLlmClient } from './anthropic.ts';
import { OpenAiCompatClient } from './openai-compat.ts';
import { CliLlmClient } from './cli.ts';
import type { LlmClient } from './types.ts';

export interface RunLlm {
  llm: LlmClient;
  plannerModel: string;
  executorModel: string;
  /** Anthropic beta server features (context editing, refusal fallbacks). Only for Claude. */
  serverFeatures: boolean;
  /** For logs and the run's meta: `anthropic`, `openai`, …, or `platform` (operator's env key). */
  provider: string;
}

export type LlmResolver = (repo: RepoRow) => Promise<RunLlm>;

export class NoAiError extends Error {}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Builds a client from a stored connection. Exported for tests. */
export function clientFor(
  kind: AiProviderKind,
  secret: string,
  meta: Record<string, unknown>,
  opts: { fetch?: typeof fetch; allowLocalCli?: boolean } = {},
): RunLlm {
  const info = AI_PROVIDERS[kind];
  if (info.local) {
    // Phase 9.8: the subscription signed in to the CLI on this machine. Empty model = the CLI's default.
    if (!opts.allowLocalCli)
      throw new NoAiError(
        `${info.label} uses a CLI account on the server, which is disabled here (ALLOW_LOCAL_CLI_PROVIDERS).`,
      );
    return {
      llm: new CliLlmClient({ kind: kind as 'claude_cli' | 'codex_cli' }),
      plannerModel: str(meta.plannerModel) ?? info.defaultModels?.planner ?? '',
      executorModel: str(meta.executorModel) ?? info.defaultModels?.executor ?? '',
      serverFeatures: false,
      provider: kind,
    };
  }
  const planner = str(meta.plannerModel) ?? info.defaultModels?.planner ?? null;
  const executor = str(meta.executorModel) ?? info.defaultModels?.executor ?? planner;
  if (!planner || !executor)
    throw new NoAiError(
      `Pick a planner and executor model for the ${info.label} connection (workspace settings → Connections).`,
    );
  if (kind === 'anthropic')
    return {
      llm: new AnthropicLlmClient({ apiKey: secret }),
      plannerModel: planner,
      executorModel: executor,
      serverFeatures: true,
      provider: kind,
    };
  const max = typeof meta.maxOutputTokens === 'number' ? meta.maxOutputTokens : undefined;
  return {
    llm: new OpenAiCompatClient({
      provider: kind,
      apiKey: secret,
      baseUrl: info.baseUrl,
      ...(max ? { maxOutputTokens: max } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    }),
    plannerModel: planner,
    executorModel: executor,
    serverFeatures: false,
    provider: kind,
  };
}

/**
 * Resolution (§9.5):
 *   1. Workspace repos use their AI connection (repo override → primary → newest).
 *   2. With no connection, the operator's env key only if `PLATFORM_FALLBACK_CREDENTIALS` is on.
 *   3. Legacy repos (no workspace, from the single-tenant era) keep the env key.
 */
export function makeLlmResolver(d: {
  db: Db;
  secretsKey: string;
  /** The env-configured client (ANTHROPIC_API_KEY + PLANNER_MODEL/EXECUTOR_MODEL), if any. */
  platform: RunLlm | null;
  platformFallback: boolean;
  allowLocalCli?: boolean;
}): LlmResolver {
  return async (repo) => {
    if (repo.workspaceId) {
      const cred = await resolveCredential(d.db, d.secretsKey, {
        workspaceId: repo.workspaceId,
        repoId: repo.id,
        kind: 'ai',
      });
      if (cred)
        return clientFor(cred.kind as AiProviderKind, cred.secret, cred.meta, {
          allowLocalCli: !!d.allowLocalCli,
        });
      if (d.platformFallback && d.platform) return d.platform;
      throw new NoAiError('No AI provider is connected for this workspace (settings → Connections).');
    }
    if (d.platform) return d.platform;
    throw new NoAiError('No AI provider configured (ANTHROPIC_API_KEY is not set).');
  };
}
