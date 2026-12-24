import { readFileSync } from 'node:fs';
import { MODEL_PRICES, Plan, planOutputSchema, type AiReviewConfig } from '@air/shared';
import type { DiffContext } from '../repo/diff.ts';
import { usageCost, type LlmClient, type LlmMessageParam, type LlmRequest } from '../llm/types.ts';

const SYSTEM_PROMPT = readFileSync(new URL('./prompts/planner.md', import.meta.url), 'utf8');

export interface PlannerInput {
  config: AiReviewConfig;
  diff: DiffContext;
  branch: string;
  prTitle?: string | undefined;
  prBody?: string | undefined;
  /** ClickUp task ids found in the branch name / PR text / commits. */
  taskIds: string[];
}

export interface PlannerResult {
  plan: Plan;
  attempts: number;
  tokensIn: number;
  tokensOut: number;
  cost: number;
}

export class PlannerError extends Error {}

const esc = (s: string) => s.replace(/<\/(\w+)>/g, '<\\/$1>');

/** Phase 10: how scenarios start and what the agent can do on each platform. */
export function platformNote(p: 'web' | 'android' | 'ios' | 'macos'): string {
  if (p === 'web') return 'web app in a browser (desktop viewport)';
  const name = {
    android: 'Android app on an emulator',
    ios: 'iOS app on a simulator',
    macos: 'macOS desktop app',
  }[p];
  return [
    `native ${name}. There are no URLs: set every startPath to "/" (the app is relaunched at its start`,
    'screen; its data, including a login, is kept between scenarios) or to a deep link the diff defines.',
    'The agent taps, types, swipes and presses device keys; write steps with the on-screen labels.',
    'When the app opens a browser or another app, expect what that screen shows, never URL text or query',
    'parameters (the agent cannot read a full URL there).',
    p === 'macos' ? 'Window size matters for layout changes: say so in the steps when it does.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The user message: everything the planner knows about the change, in tagged sections. */
export function plannerPrompt(i: PlannerInput): string {
  const d = i.diff;
  const fileList = d.files
    .map((f) => `${f.status} ${f.oldPath ? `${f.oldPath} → ` : ''}${f.path} [${f.kind}]`)
    .join('\n');
  return [
    '<planner-request>',
    `<app-description>${esc(i.config.app.description || '(none given)')}</app-description>`,
    `<platform>${platformNote(i.config.target.platform)}</platform>`,
    `<branch>${esc(i.branch)}</branch>`,
    i.prTitle ? `<pr-title>${esc(i.prTitle)}</pr-title>` : '',
    i.prBody ? `<pr-body>\n${esc(i.prBody.slice(0, 8000))}\n</pr-body>` : '',
    d.commitMessages.length
      ? `<commit-messages>\n${esc(d.commitMessages.join('\n---\n').slice(0, 6000))}\n</commit-messages>`
      : '',
    `<limits>At most ${i.config.limits.maxScenarios} scenarios and 10 features.</limits>`,
    `<clickup-task-ids>${i.taskIds.join(', ') || '(none)'}</clickup-task-ids>`,
    `<route-hints>\n${d.routeHints.join('\n') || '(none detected)'}\n</route-hints>`,
    `<changed-files>\n${fileList || '(no files in scope)'}\n</changed-files>`,
    d.truncatedFiles.length
      ? `<truncated>Diffs cut for budget: ${d.truncatedFiles.join(', ')}</truncated>`
      : '',
    `<diff>\n${esc(d.diff)}\n</diff>`,
    '</planner-request>',
    '',
    'Write the review plan for this change.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * One planning call (§5.16) with structured output. Forced `tool_choice` is rejected by Claude Opus 5.5,
 * so the plan comes back as schema-constrained JSON; zod still validates the cross-references the JSON
 * schema cannot express, and one retry gets the validation errors.
 */
export async function planChange(
  llm: LlmClient,
  input: PlannerInput,
  opts: { model: string; serverFeatures: boolean; signal?: AbortSignal; maxAttempts?: number },
): Promise<PlannerResult> {
  const price = MODEL_PRICES[opts.model] ?? { input: 5, output: 25 };
  const messages: LlmMessageParam[] = [{ role: 'user', content: plannerPrompt(input) }];
  const maxAttempts = opts.maxAttempts ?? 2;
  const total = { tokensIn: 0, tokensOut: 0, cost: 0 };
  let lastError = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const req: LlmRequest = {
      model: opts.model,
      max_tokens: 32000,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: planOutputSchema() },
      },
      ...(opts.serverFeatures
        ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
        : {}),
    };
    const res = await llm.create(req, opts.signal ? { signal: opts.signal } : {});
    const u = usageCost(res.usage, price);
    total.tokensIn += u.tokensIn;
    total.tokensOut += u.tokensOut;
    total.cost += u.cost;

    if (res.stop_reason === 'refusal') throw new PlannerError('The model declined to plan this change.');
    if (res.stop_reason === 'max_tokens')
      lastError = 'The plan was cut off (max_tokens). Write a shorter plan.';
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    if (res.stop_reason !== 'max_tokens') {
      let json: unknown;
      try {
        json = JSON.parse(text);
        const parsed = Plan.safeParse(json);
        if (parsed.success) {
          if (parsed.data.scenarios.length > input.config.limits.maxScenarios) {
            lastError = `The plan has ${parsed.data.scenarios.length} scenarios; the limit is ${input.config.limits.maxScenarios}.`;
          } else {
            return { plan: parsed.data, attempts: attempt, ...total };
          }
        } else {
          lastError = parsed.error.issues
            .map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`)
            .join('\n');
        }
      } catch {
        lastError = 'The response was not valid JSON.';
      }
    }
    // Append-only retry: keep the assistant turn as returned and add the validation errors.
    messages.push({ role: 'assistant', content: res.content });
    messages.push({
      role: 'user',
      content: `That plan is invalid:\n${lastError}\n\nReturn the full corrected plan.`,
    });
  }
  throw new PlannerError(`Planner returned an invalid plan after ${maxAttempts} attempts:\n${lastError}`);
}
