import { readFileSync } from 'node:fs';
import { MODEL_PRICES, type AiVerdict, type CheckResult, type PlanScenario } from '@air/shared';
import type { RunSession, Surface } from '../surface/types.ts';
import { reviewerNotesBlock, type RunController } from '../run/controller.ts';
import {
  usageCost,
  type LlmClient,
  type LlmMessageParam,
  type LlmRequest,
  type LlmToolResult,
} from '../llm/types.ts';
import { executeTool, toolDefinitions, type ToolContext } from './tools.ts';

const APP_LABEL = { web: 'web', android: 'Android', ios: 'iOS', macos: 'macOS desktop' } as const;

const SYSTEM_PROMPT = readFileSync(new URL('./prompts/executor.md', import.meta.url), 'utf8');

export interface ExecutorOptions {
  llm: LlmClient;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  session: RunSession;
  previewUrl: string;
  secrets: Map<string, string>;
  /** Shared across scenarios of a run: first use of each secret requires approval (§5.5). */
  usedSecrets: Set<string>;
  runDeadline: number;
  signal?: AbortSignal;
  /** Use beta server features (context editing, refusal fallbacks). Off for the scripted client. */
  serverFeatures: boolean;
}

export interface ScenarioOutcome {
  verdict: AiVerdict;
  status: 'passed' | 'failed' | 'blocked' | 'skipped';
  aborted: boolean;
  tracePath: string | null;
  videoPath: string | null;
  failedActionShot: string | null;
}

/** Runs one scenario through the agent loop (§5.6). The conversation is append-only (preserved thinking). */
export async function runScenario(
  ctl: RunController,
  opts: ExecutorOptions,
  scenario: PlanScenario,
  scenarioRowId: string,
  extraInstruction?: string,
): Promise<ScenarioOutcome> {
  const cfg = ctl.config;
  const surface: Surface = await opts.session.newScenario(`${scenario.id}-${scenarioRowId.slice(0, 8)}`);
  let seq = 0;
  const checks: CheckResult[] = [];
  const ctx: ToolContext = {
    ctl,
    surface,
    scenarioId: scenarioRowId,
    previewUrl: opts.previewUrl,
    allowedOrigins: cfg.allowedOrigins,
    secrets: opts.secrets,
    usedSecrets: opts.usedSecrets,
    riskyKeywords: cfg.review.riskyKeywords,
    nextSeq: () => ++seq,
    checks,
    askHumanTimeoutMs: cfg.review.askHumanTimeoutMinutes * 60_000,
    lastShotKey: null,
  };
  ctl.onTakeoverEnded = () => {
    surface.invalidate();
    ctl.queueInstruction('A human interacted with the page. Call snapshot before acting.');
  };
  ctl.gate.scenarioStarted();

  const finish = async (
    verdict: AiVerdict['verdict'],
    summary: string,
    observations: string[] = [],
    status?: ScenarioOutcome['status'],
    aborted = false,
  ): Promise<ScenarioOutcome> => {
    const files = await opts.session.closeScenario(surface);
    return {
      verdict: { verdict, summary, observations, checks },
      status: status ?? (verdict === 'pass' ? 'passed' : verdict === 'fail' ? 'failed' : 'blocked'),
      aborted,
      ...files,
      failedActionShot: ctx.lastShotKey,
    };
  };

  try {
    // Initial navigation to startPath goes through the gate too.
    const nav = await executeTool(ctx, 'navigate', {
      path: scenario.startPath,
      reason: `Open ${scenario.startPath} to start “${scenario.title}”`,
    });
    if (nav.kind === 'stop')
      return await finish(
        nav.reason === 'aborted' ? 'blocked' : 'blocked',
        nav.message,
        [],
        nav.reason === 'skipped' ? 'skipped' : 'blocked',
        nav.reason === 'aborted',
      );
    const initial = nav.kind === 'result' ? nav.text : '';

    const secretNames = [...opts.secrets.keys()];
    const scenarioJson = JSON.stringify(
      {
        id: scenario.id,
        title: scenario.title,
        startPath: scenario.startPath,
        steps: scenario.steps,
        expected: scenario.expected,
        risk: scenario.risk,
      },
      null,
      2,
    );
    const intro = [
      surface.platform === 'web'
        ? `Preview base URL: ${opts.previewUrl}`
        : `You are testing a native ${APP_LABEL[surface.platform]} app (${opts.previewUrl}). There is no URL bar: use the snapshot, tap and swipe. Refs work like on the web. When a tap opens another app (a browser, a map), you see that app's screen, but URLs there are often cut short: verify what the opened screen shows, not its URL, and do not write checks on URL text.`,
      `Scenario:\n${scenarioJson}`,
      secretNames.length
        ? `Available secrets (names only): ${secretNames.join(', ')}`
        : 'No secrets are configured.',
      reviewerNotesBlock(ctl.reviewerNotes, extraInstruction),
      extraInstruction ? `Instruction from human reviewer (re-run): ${extraInstruction}` : '',
      `You are now on the start page (navigation result):\n${initial}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: LlmMessageParam[] = [{ role: 'user', content: intro }];
    const tools = toolDefinitions(surface.platform);
    const price = MODEL_PRICES[opts.model] ?? { input: 8, output: 40 };
    let steps = 0;
    let nudges = 0;

    while (true) {
      if (ctl.gate.aborted) return await finish('blocked', 'Run aborted by reviewer', [], 'blocked', true);
      if (ctl.gate.skipRequested) return await finish('blocked', 'Skipped by reviewer', [], 'skipped');
      if (Date.now() > opts.runDeadline)
        return await finish('blocked', `Run time limit (${cfg.limits.maxRunMinutes} min) reached`);
      if (ctl.costUsd >= cfg.limits.maxCostUsd)
        return await finish('blocked', `Cost limit ($${cfg.limits.maxCostUsd}) reached`);
      if (steps >= cfg.limits.maxStepsPerScenario)
        return await finish('blocked', `Step limit (${cfg.limits.maxStepsPerScenario}) reached`);
      steps += 1;

      const req: LlmRequest = {
        model: opts.model,
        max_tokens: 16000,
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools,
        messages,
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: opts.effort },
        cache_control: { type: 'ephemeral' },
        ...(opts.serverFeatures
          ? {
              betas: ['context-management-2025-06-27', 'server-side-fallback-2026-07-01'],
              fallbacks: 'default' as const,
              // Old snapshot-bearing tool results are cleared server-side (keeps the history append-only).
              context_management: {
                edits: [
                  {
                    type: 'clear_tool_uses_20250919' as const,
                    trigger: { type: 'input_tokens' as const, value: 40_000 },
                    keep: { type: 'tool_uses' as const, value: 4 },
                    exclude_tools: ['check', 'finish_scenario', 'ask_human'],
                  },
                ],
              },
            }
          : {}),
      };
      const res = await opts.llm.create(req, opts.signal ? { signal: opts.signal } : {});
      const u = usageCost(res.usage, price);
      ctl.setCost(await ctl.recorder.addUsage(u.tokensIn, u.tokensOut, u.cost));

      if (res.stop_reason === 'refusal')
        return await finish('blocked', 'The model declined to continue this scenario.');

      for (const b of res.content) {
        if (b.type === 'text' && b.text.trim()) ctl.agentText(ctx.scenarioId, b.text.trim());
        if (b.type === 'thinking' && b.thinking.trim())
          ctl.agentText(ctx.scenarioId, `💭 ${b.thinking.trim()}`);
      }
      messages.push({ role: 'assistant', content: res.content });

      const toolUses = res.content.filter((b) => b.type === 'tool_use');
      if (!toolUses.length) {
        if (res.stop_reason === 'pause_turn') continue;
        if (++nudges > 3) return await finish('blocked', 'Agent stopped without a verdict');
        messages.push({
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Continue the scenario with a tool call. When done, call finish_scenario.',
            },
            ...instructionBlocks(ctl),
          ],
        });
        continue;
      }

      const results: LlmToolResult[] = [];
      let finished: ScenarioOutcome | null = null;
      for (const tu of toolUses) {
        if (finished) {
          results.push({
            type: 'tool_result',
            tool_use_id: tu.id,
            content: 'Not executed: the scenario already finished.',
            is_error: true,
          });
          continue;
        }
        const out = await executeTool(ctx, tu.name, tu.input);
        if (out.kind === 'finish') {
          // A pass with failing checks is not a pass.
          const failed = checks.filter((c) => !c.pass);
          const overridden = out.verdict === 'pass' && failed.length > 0;
          const verdict = overridden ? 'fail' : out.verdict;
          const summary = overridden
            ? `${failed.length} check(s) failed: ${failed.map((c) => `expected “${c.expected}”, got “${c.actual}”`).join('; ')}`
            : out.summary;
          const obs = overridden
            ? [
                `Agent reported pass (“${out.summary}”), changed to fail because checks failed.`,
                ...out.observations,
              ]
            : out.observations;
          finished = await finish(verdict, summary, obs);
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Scenario finished.' });
        } else if (out.kind === 'stop') {
          finished =
            out.reason === 'aborted'
              ? await finish('blocked', 'Run aborted by reviewer', [], 'blocked', true)
              : out.reason === 'skipped'
                ? await finish('blocked', 'Skipped by reviewer', [], 'skipped')
                : await finish('blocked', out.message);
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.message, is_error: true });
        } else {
          results.push({
            type: 'tool_result',
            tool_use_id: tu.id,
            ...(out.isError ? { is_error: true } : {}),
            content: out.image
              ? [
                  { type: 'text', text: out.text },
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/jpeg', data: out.image.toString('base64') },
                  },
                ]
              : out.text,
          });
        }
      }
      if (finished) return finished;
      messages.push({ role: 'user', content: [...results, ...instructionBlocks(ctl)] });
    }
  } catch (e) {
    if (ctl.gate.aborted) return await finish('blocked', 'Run aborted by reviewer', [], 'blocked', true);
    return await finish('blocked', `Agent error: ${(e as Error).message.slice(0, 500)}`);
  } finally {
    ctl.onTakeoverEnded = null;
  }
}

function instructionBlocks(ctl: RunController): { type: 'text'; text: string }[] {
  return ctl
    .drainInstructions()
    .map((t) => ({ type: 'text' as const, text: `Instruction from human reviewer: ${t}` }));
}
