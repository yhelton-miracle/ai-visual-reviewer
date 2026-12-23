// Phase 9.2: "Test" for a connection. Calls a cheap read-only endpoint; never sends the secret anywhere else.
import { AI_PROVIDERS, type ConnectionKind } from '@air/shared';
import { checkLocalCli } from './local-cli.ts';
import { requestJson } from '../review/http.ts';

export interface CheckResult {
  ok: boolean;
  detail: string;
  /** Account/workspace the token belongs to (shown next to the connection). */
  account?: string;
  /** Model ids the key can use (AI providers), to pick from. */
  models?: string[];
}

export interface CheckBases {
  githubApiBase: string;
  slackApiBase: string;
  clickupApiBase: string;
}

const once = { retries: 0 };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Model lists are long; keep chat-capable ids, newest-looking first, capped. */
function tidyModels(ids: string[]): string[] {
  const skip = /(embed|tts|whisper|dall-e|image|audio|moderation|realtime|transcribe|search|aqa)/i;
  return [...new Set(ids.filter((i) => !skip.test(i)))].sort((a, b) => b.localeCompare(a)).slice(0, 200);
}

export async function checkConnection(
  kind: ConnectionKind,
  secret: string,
  b: CheckBases,
): Promise<CheckResult> {
  try {
    switch (kind) {
      case 'anthropic': {
        const r = await requestJson<{ data: { id: string; display_name?: string }[] }>(
          `${AI_PROVIDERS.anthropic.baseUrl}/v1/models?limit=100`,
          { headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01' } },
          once,
        );
        const models = r.data.map((m) => m.id);
        return {
          ok: true,
          detail: `Key works · ${models.length} models available.`,
          models: tidyModels(models),
        };
      }
      case 'openai':
      case 'gemini': {
        const r = await requestJson<{ data: { id: string }[] }>(
          `${AI_PROVIDERS[kind].baseUrl}/models`,
          { headers: { authorization: `Bearer ${secret}` } },
          once,
        );
        const models = r.data.map((m) => m.id.replace(/^models\//, ''));
        return {
          ok: true,
          detail: `Key works · ${models.length} models available.`,
          models: tidyModels(models),
        };
      }
      case 'openrouter': {
        const key = await requestJson<{ data: { label?: string; limit?: number | null; usage?: number } }>(
          `${AI_PROVIDERS.openrouter.baseUrl}/key`,
          { headers: { authorization: `Bearer ${secret}` } },
          once,
        );
        const list = await requestJson<{ data: { id: string }[] }>(
          `${AI_PROVIDERS.openrouter.baseUrl}/models`,
          {},
          once,
        ).catch(() => ({ data: [] }));
        const limit =
          key.data.limit == null
            ? 'no credit limit'
            : `$${(key.data.limit - (key.data.usage ?? 0)).toFixed(2)} left`;
        return {
          ok: true,
          detail: `Key works · ${limit}.`,
          ...(key.data.label ? { account: key.data.label } : {}),
          models: tidyModels(list.data.map((m) => m.id)),
        };
      }
      case 'github': {
        const u = await requestJson<{ login: string }>(
          `${b.githubApiBase}/user`,
          {
            headers: {
              authorization: `Bearer ${secret}`,
              accept: 'application/vnd.github+json',
              'x-github-api-version': '2022-11-28',
            },
          },
          once,
        );
        return { ok: true, detail: `Signed in as @${u.login}.`, account: u.login };
      }
      case 'slack': {
        const r = await requestJson<{ ok: boolean; error?: string; team?: string; user?: string }>(
          `${b.slackApiBase}/auth.test`,
          {
            method: 'POST',
            headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json; charset=utf-8' },
            body: '{}',
          },
          once,
        );
        if (!r.ok) return { ok: false, detail: `Slack refused the token: ${r.error ?? 'unknown error'}.` };
        return {
          ok: true,
          detail: `Connected to ${r.team ?? 'workspace'} as ${r.user ?? 'bot'}.`,
          ...(r.team ? { account: r.team } : {}),
        };
      }
      case 'clickup': {
        const u = await requestJson<{ user: { username?: string; email?: string } }>(
          `${b.clickupApiBase}/user`,
          { headers: { authorization: secret } },
          once,
        );
        const name = u.user.username ?? 'ClickUp user';
        return { ok: true, detail: `Signed in as ${name}.`, account: name };
      }
      case 'bitbucket':
        return { ok: false, detail: 'Bitbucket support is coming soon.' };
      case 'claude_cli':
      case 'codex_cli':
      case 'gh_cli':
        return await checkLocalCli(kind);
    }
  } catch (e) {
    return { ok: false, detail: msg(e) };
  }
}
