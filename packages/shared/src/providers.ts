// Phase 9.2/9.5: provider catalogue shared by the orchestrator (connection checks) and the worker (LLM calls).
import type { AiProviderKind, ConnectionKind } from './enums.ts';

export interface AiProviderInfo {
  kind: AiProviderKind;
  label: string;
  /** Base URL of the API. Non-Anthropic providers speak the OpenAI chat-completions dialect here. */
  baseUrl: string;
  /** Where users create a key. */
  keysUrl: string;
  /** Default models when the connection has none selected (only where we know them to be current). */
  defaultModels?: { planner: string; executor: string };
  /** OAuth flow available instead of pasting a key. */
  oauth?: boolean;
}

export const AI_PROVIDERS: Record<AiProviderKind, AiProviderInfo> = {
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com',
    keysUrl: 'https://console.anthropic.com/settings/keys',
    defaultModels: { planner: 'claude-opus-5-5', executor: 'claude-sonnet-5-5' },
  },
  openai: {
    kind: 'openai',
    label: 'OpenAI (GPT / Codex)',
    baseUrl: 'https://api.openai.com/v1',
    keysUrl: 'https://platform.openai.com/api-keys',
  },
  gemini: {
    kind: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keysUrl: 'https://aistudio.google.com/apikey',
  },
  openrouter: {
    kind: 'openrouter',
    label: 'OpenRouter (any model)',
    baseUrl: 'https://openrouter.ai/api/v1',
    keysUrl: 'https://openrouter.ai/keys',
    oauth: true,
  },
};

export interface ConnectionKindInfo {
  kind: ConnectionKind;
  label: string;
  group: 'ai' | 'git' | 'delivery';
  /** What the secret is, shown as the input label. */
  secretLabel: string;
  /** Extra non-secret fields saved in meta. */
  helpUrl: string;
  available: boolean;
}

export const CONNECTION_KINDS: ConnectionKindInfo[] = [
  ...Object.values(AI_PROVIDERS).map((p) => ({
    kind: p.kind,
    label: p.label,
    group: 'ai' as const,
    secretLabel: 'API key',
    helpUrl: p.keysUrl,
    available: true,
  })),
  {
    kind: 'github',
    label: 'GitHub',
    group: 'git',
    secretLabel: 'Fine-grained personal access token (github_pat_…)',
    helpUrl: 'https://github.com/settings/personal-access-tokens/new',
    available: true,
  },
  {
    kind: 'bitbucket',
    label: 'Bitbucket',
    group: 'git',
    secretLabel: 'App password',
    helpUrl: 'https://bitbucket.org/account/settings/app-passwords/',
    available: false,
  },
  {
    kind: 'slack',
    label: 'Slack',
    group: 'delivery',
    secretLabel: 'Bot token (xoxb-…)',
    helpUrl: 'https://api.slack.com/apps',
    available: true,
  },
  {
    kind: 'clickup',
    label: 'ClickUp',
    group: 'delivery',
    secretLabel: 'Personal API token (pk_…)',
    helpUrl: 'https://app.clickup.com/settings/apps',
    available: true,
  },
];

/** Cheap shape checks so obvious paste mistakes fail before a network round trip. */
export function secretLooksValid(kind: ConnectionKind, secret: string): string | null {
  const s = secret.trim();
  if (s.length < 8 || s.length > 4096 || /\s/.test(s)) return 'That does not look like a token.';
  if (kind === 'slack' && !/^xox[bp]-/.test(s)) return 'Slack bot tokens start with xoxb-.';
  if (kind === 'anthropic' && !/^sk-ant-/.test(s)) return 'Anthropic keys start with sk-ant-.';
  if (kind === 'openrouter' && !/^sk-or-/.test(s)) return 'OpenRouter keys start with sk-or-.';
  return null;
}
