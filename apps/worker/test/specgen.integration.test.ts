import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun } from '../src/run/execute.ts';
import { MemoryRecorder } from '../src/run/recorder.ts';
import { ScriptedLlmClient } from '../src/llm/scripted.ts';
import type { RunController } from '../src/run/controller.ts';
import { generateSpec, type GeneratedSpec } from '../src/specgen/codegen.ts';
import { verifySpecs } from '../src/specgen/verify.ts';
import { DEMO_SETUP, DEMO_URL, demoPlan, demoScript, ensureDemoTarget, testConfig } from './helpers.ts';

let stop: () => void;
beforeAll(async () => {
  stop = await ensureDemoTarget();
}, 60_000);
afterAll(() => stop?.());

const secrets = new Map([
  ['TEST_USER_EMAIL', 'demo@example.com'],
  ['TEST_USER_PASSWORD', 'demo1234'],
]);

async function recordDemo() {
  const recorder = new MemoryRecorder();
  let ctl: RunController | undefined;
  await executeRun({
    runId: recorder.runId,
    config: testConfig(),
    plan: demoPlan(),
    previewUrl: DEMO_URL,
    recorder,
    llm: new ScriptedLlmClient(demoScript()),
    model: 'claude-sonnet-5-5',
    headless: true,
    secrets,
    setupScriptPath: DEMO_SETUP,
    serverFeatures: false,
    sinks: [
      {
        send: (m) => {
          if (m.type === 'gate.mode' && m.mode === 'awaiting_approval') {
            const id = ctl?.gate.state.pending?.id;
            if (id) setTimeout(() => ctl?.gate.decide(id, true), 10);
          }
        },
      },
    ],
    onController: (c) => {
      ctl = c;
    },
  });
  return recorder;
}

describe('spec generation (Phase 7)', () => {
  let specs: GeneratedSpec[] = [];

  it('generates deterministic specs from the recorded demo run', async () => {
    const recorder = await recordDemo();
    const plan = demoPlan();
    const scenarios = [...recorder.scenarios.values()].filter((s) => s.status === 'passed');
    expect(scenarios.length).toBe(5);
    const order = new Map(plan.scenarios.map((s, i) => [s.id, i]));
    scenarios.sort((a, b) => (order.get(a.planScenarioId) ?? 0) - (order.get(b.planScenarioId) ?? 0));
    specs = scenarios.map((s) =>
      generateSpec(
        {
          planScenarioId: s.planScenarioId,
          title: s.title,
          actions: [...recorder.actions.values()]
            .filter((a) => a.scenarioId === s.id)
            .sort((a, b) => a.seq - b.seq)
            .map((a) => ({
              tool: a.tool,
              args: a.args,
              locator: a.locator ?? null,
              targetLabel: a.targetLabel,
              ok: a.ok ?? null,
              decision: a.decision ?? null,
              duringTakeover: a.duringTakeover ?? false,
              result: a.result,
            })),
        },
        { outputDir: 'e2e/ai-generated' },
      ),
    );
    const create = specs.find((s) => s.planScenarioId === 'create-note')!;
    expect(create.path).toBe('e2e/ai-generated/create-note.spec.ts');
    expect(create.code).toContain("import { test, expect } from '@playwright/test';");
    expect(create.code).toContain(
      "await page.getByRole('button', { name: 'Save note', exact: true }).click();",
    );
    expect(create.code).toMatch(/await expect\(/);
    expect(specs.every((s) => !s.code.includes('demo1234'))).toBe(true);
  }, 120_000);

  it('the specs pass against the preview', async () => {
    const res = await verifySpecs(specs, { previewUrl: DEMO_URL, setupScriptPath: DEMO_SETUP, secrets });
    for (const r of res) expect(r.passed, `${r.planScenarioId}: ${r.output}`).toBe(true);
  }, 180_000);

  it('the specs catch the regression behind ?bug=1', async () => {
    const res = await verifySpecs(specs, {
      previewUrl: `${DEMO_URL.replace(/\/$/, '')}/?bug=1`,
      setupScriptPath: DEMO_SETUP,
      secrets,
    });
    const create = res.find((r) => r.planScenarioId === 'create-note')!;
    expect(create.passed).toBe(false);
  }, 180_000);
});
