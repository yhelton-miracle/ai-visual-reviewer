import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun } from '../src/run/execute.ts';
import { MemoryRecorder } from '../src/run/recorder.ts';
import { ScriptedLlmClient } from '../src/llm/scripted.ts';
import type { ServerMessage } from '@air/shared';
import type { RunController } from '../src/run/controller.ts';
import { DEMO_SETUP, DEMO_URL, demoPlan, demoScript, ensureDemoTarget, testConfig } from './helpers.ts';

let stop: () => void;
beforeAll(async () => {
  stop = await ensureDemoTarget();
}, 60_000);
afterAll(() => stop?.());

async function runDemo(previewUrl: string) {
  const recorder = new MemoryRecorder();
  const events: ServerMessage[] = [];
  let ctlRef: RunController | undefined;
  const res = await executeRun({
    runId: recorder.runId,
    config: testConfig(),
    plan: demoPlan(),
    previewUrl,
    recorder,
    llm: new ScriptedLlmClient(demoScript()),
    model: 'claude-sonnet-5-5',
    headless: true,
    secrets: new Map([
      ['TEST_USER_EMAIL', 'demo@example.com'],
      ['TEST_USER_PASSWORD', 'demo1234'],
    ]),
    setupScriptPath: DEMO_SETUP,
    serverFeatures: false,
    sinks: [
      {
        send: (m) => {
          events.push(m);
          // auto-approve risky actions (a human would click Approve)
          if (m.type === 'gate.mode' && m.mode === 'awaiting_approval') {
            const id = ctlRef?.gate.state.pending?.id;
            if (id) setTimeout(() => ctlRef?.gate.decide(id, true), 10);
          }
        },
      },
    ],
    onController: (ctl) => {
      ctlRef = ctl;
    },
  });
  return { ...res, recorder, events };
}

describe('worker integration (scripted LLM, real Chromium, demo target)', () => {
  it('runs the demo plan and produces the right verdicts', async () => {
    const { end, error, recorder, events } = await runDemo(DEMO_URL);
    expect(error).toBeUndefined();
    expect(end).toBe('awaiting_review');
    const byPlanId = Object.fromEntries([...recorder.scenarios.values()].map((s) => [s.planScenarioId, s]));
    for (const id of [
      'create-note',
      'create-note-requires-title',
      'edit-note',
      'delete-note',
      'change-display-name',
    ]) {
      expect(byPlanId[id]?.status, `${id}: ${byPlanId[id]?.aiVerdict?.summary}`).toBe('passed');
    }
    // delete flow needed approval
    const approvals = [...recorder.actions.values()].filter((a) => a.requiresApproval);
    expect(approvals.length).toBeGreaterThanOrEqual(2);
    expect(approvals.every((a) => a.decision === 'approved')).toBe(true);
    // every mutating action has a stable locator and screenshots
    const clicks = [...recorder.actions.values()].filter((a) => a.tool === 'click' && a.ok);
    expect(clicks.length).toBeGreaterThan(3);
    expect(clicks.every((a) => a.locator && a.shotBeforeKey && a.shotAfterKey)).toBe(true);
    expect(clicks.map((a) => a.locator)).toContain(
      "page.getByRole('button', { name: 'Save note', exact: true })",
    );
    expect(events.some((e) => e.type === 'agent.text')).toBe(true);
    expect(recorder.feedback.filter((f) => f.source === 'ai_suggestion')).toHaveLength(0);
  }, 120_000);

  it('reports fail on the title scenario with ?bug=1 and suggests feedback', async () => {
    const { recorder } = await runDemo(`${DEMO_URL}/login?bug=1`);
    const create = [...recorder.scenarios.values()].find((s) => s.planScenarioId === 'create-note');
    expect(create?.status).toBe('failed');
    expect(create?.aiVerdict?.checks.some((c) => c.expected === 'Buy oat milk' && !c.pass)).toBe(true);
    const sugg = recorder.feedback.filter((f) => f.source === 'ai_suggestion');
    expect(sugg.length).toBeGreaterThanOrEqual(1);
    expect(sugg[0]).toMatchObject({ state: 'draft', kind: 'bug' });
    expect(sugg[0]?.screenshotKey).toBeTruthy();
  }, 120_000);
});
