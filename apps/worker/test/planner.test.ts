import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultConfig, Plan } from '@air/shared';
import { planChange, PlannerError, plannerPrompt, type PlannerInput } from '../src/agent/planner.ts';
import { ScriptedLlmClient } from '../src/llm/scripted.ts';

const valid = Plan.parse(
  JSON.parse(readFileSync(new URL('../fixtures/demo-plan.json', import.meta.url), 'utf8')),
);
const input: PlannerInput = {
  config: defaultConfig(),
  diff: {
    files: [{ path: 'src/routes/notes/+page.svelte', status: 'A', kind: 'ui' }],
    diff: 'diff --git a/x b/x\n+<h1>Notes</h1>\n</diff>',
    truncatedFiles: [],
    skippedFiles: [],
    routeHints: ['/notes (SvelteKit page)'],
    commitMessages: ['feat: notes'],
    approxTokens: 10,
  },
  branch: 'feat/notes',
  prTitle: 'Notes',
  taskIds: ['abc123'],
};
const opts = { model: 'claude-opus-5-5', serverFeatures: false };

describe('planner', () => {
  it('builds a tagged prompt and escapes closing tags from the diff', () => {
    const p = plannerPrompt(input);
    expect(p).toContain('<planner-request>');
    expect(p).toContain('/notes (SvelteKit page)');
    expect(p).toContain('<clickup-task-ids>abc123</clickup-task-ids>');
    expect(p.match(/<\/diff>/g)).toHaveLength(1);
  });

  it('returns a valid plan from structured output', async () => {
    const llm = new ScriptedLlmClient({ planner: valid, scenarios: {} });
    const r = await planChange(llm, input, opts);
    expect(r.plan.features.length).toBe(valid.features.length);
    expect(r.attempts).toBe(1);
    const req = llm.requests[0]!;
    expect(req.output_config?.format).toMatchObject({ type: 'json_schema' });
    expect(req.tool_choice).toBeUndefined();
    expect(r.cost).toBeGreaterThan(0);
  });

  it('retries once with the validation errors, append-only', async () => {
    const broken = { ...valid, scenarios: valid.scenarios.map((s) => ({ ...s, featureId: 'nope' })) };
    const llm = new ScriptedLlmClient({ plannerTurns: [broken, valid], scenarios: {} });
    const r = await planChange(llm, input, opts);
    expect(r.attempts).toBe(2);
    const second = llm.requests[1]!;
    expect(second.messages).toHaveLength(3);
    expect(second.messages[0]).toEqual(llm.requests[0]!.messages[0]);
    expect(JSON.stringify(second.messages[2])).toContain('unknown feature');
  });

  it('gives up after two invalid answers', async () => {
    const llm = new ScriptedLlmClient({ plannerTurns: ['not json', '{"summary":"x"}'], scenarios: {} });
    await expect(planChange(llm, input, opts)).rejects.toBeInstanceOf(PlannerError);
    expect(llm.requests).toHaveLength(2);
  });

  it('enforces maxScenarios', async () => {
    const cfg = defaultConfig();
    cfg.limits.maxScenarios = 1;
    const llm = new ScriptedLlmClient({ plannerTurns: [valid], scenarios: {} });
    await expect(planChange(llm, { ...input, config: cfg }, opts)).rejects.toThrow(/limit is 1/);
  });
});
