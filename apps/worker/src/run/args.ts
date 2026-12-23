import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultConfig, parseConfig, Plan, type AiReviewConfig } from '@air/shared';
import { AnthropicLlmClient } from '../llm/anthropic.ts';
import { LlmScript, ScriptedLlmClient } from '../llm/scripted.ts';
import type { LlmClient } from '../llm/types.ts';

/** Flags shared by `cli` and `dev-run` (node:util parseArgs format). */
export const COMMON_OPTIONS = {
  url: { type: 'string' },
  plan: { type: 'string' },
  config: { type: 'string' },
  scripted: { type: 'string' },
  setup: { type: 'string' },
  secret: { type: 'string', multiple: true, default: [] as string[] },
  continuous: { type: 'boolean', default: false },
  speed: { type: 'string' },
  model: { type: 'string' },
  artifacts: { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

export interface CommonArgs {
  url?: string | undefined;
  plan?: string | undefined;
  config?: string | undefined;
  scripted?: string | undefined;
  setup?: string | undefined;
  secret?: string[] | undefined;
  continuous?: boolean | undefined;
  speed?: string | undefined;
  model?: string | undefined;
  artifacts?: string | undefined;
}

export interface Loaded {
  config: AiReviewConfig;
  plan: Plan;
  secrets: Map<string, string>;
  llm: LlmClient;
  scripted: boolean;
  model: string;
  setupScriptPath?: string;
  artifactsDir?: string;
}

export function loadCommon(a: CommonArgs & { url: string; plan: string }): Loaded {
  const config = a.config ? parseConfig(readFileSync(resolve(a.config), 'utf8')) : defaultConfig();
  if (a.continuous) config.review.mode = 'continuous';
  if (a.speed) config.review.stepDelayMs = Number(a.speed);
  const plan = Plan.parse(JSON.parse(readFileSync(resolve(a.plan), 'utf8')));
  const secrets = new Map(
    (a.secret ?? []).map((kv) => {
      const i = kv.indexOf('=');
      if (i < 1) throw new Error(`--secret expects NAME=value, got ${kv.split('=')[0]}`);
      return [kv.slice(0, i), kv.slice(i + 1)] as const;
    }),
  );
  const llm: LlmClient = a.scripted
    ? new ScriptedLlmClient(LlmScript.parse(JSON.parse(readFileSync(resolve(a.scripted), 'utf8'))))
    : new AnthropicLlmClient();
  return {
    config,
    plan,
    secrets,
    llm,
    scripted: !!a.scripted,
    model: a.model ?? process.env.EXECUTOR_MODEL ?? 'claude-sonnet-5-5',
    ...(a.setup ? { setupScriptPath: resolve(a.setup) } : {}),
    ...(a.artifacts ? { artifactsDir: resolve(a.artifacts) } : {}),
  };
}
