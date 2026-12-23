// Phase 9.2/9.5: provider catalogue shared by the orchestrator (connection checks) and the worker (LLM calls).
import { isLocalCliKind, type AiProviderKind, type ConnectionKind } from './enums.ts';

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
  /** Phase 9.8: runs through a signed-in CLI on the worker machine (the user's subscription, no key). */
  local?: { command: string; signIn: string };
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
  claude_cli: {
    kind: 'claude_cli',
    label: 'Claude Code (your Claude subscription)',
    baseUrl: '',
    keysUrl: 'https://code.claude.com/docs/en/setup',
    // CLI aliases: always the latest Opus / Sonnet the subscription offers.
    defaultModels: { planner: 'opus', executor: 'sonnet' },
    local: { command: 'claude', signIn: 'claude auth login' },
  },
  codex_cli: {
    kind: 'codex_cli',
    label: 'Codex CLI (your ChatGPT plan)',
    baseUrl: '',
    keysUrl: 'https://developers.openai.com/codex/cli',
    // Empty = the model configured in Codex itself.
    defaultModels: { planner: '', executor: '' },
    local: { command: 'codex', signIn: 'codex login' },
  },
};

export interface ConnectionKindInfo {
  kind: ConnectionKind;
  label: string;
  group: 'ai' | 'git' | 'delivery';
  /** Phase 9.8: uses a CLI account on this machine instead of a pasted secret. */
  local?: boolean;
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
    secretLabel: p.local ? '' : 'API key',
    helpUrl: p.keysUrl,
    available: true,
    ...(p.local ? { local: true } : {}),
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
    kind: 'gh_cli',
    label: 'GitHub CLI (your gh login)',
    group: 'git',
    secretLabel: '',
    helpUrl: 'https://cli.github.com/manual/gh_auth_login',
    available: true,
    local: true,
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
  if (isLocalCliKind(kind)) return null;
  const s = secret.trim();
  if (s.length < 8 || s.length > 4096 || /\s/.test(s)) return 'That does not look like a token.';
  if (kind === 'slack' && !/^xox[bp]-/.test(s)) return 'Slack bot tokens start with xoxb-.';
  if (kind === 'anthropic' && !/^sk-ant-/.test(s)) return 'Anthropic keys start with sk-ant-.';
  if (kind === 'openrouter' && !/^sk-or-/.test(s)) return 'OpenRouter keys start with sk-or-.';
  return null;
}
