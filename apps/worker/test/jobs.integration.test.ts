import { readFileSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRun,
  createTestDb,
  getRun,
  latestPlan,
  listActions,
  listFeatures,
  listFeedback,
  listScenarios,
  materializePlan,
  savePlan,
  upsertRepo,
  updateFeature,
  listGeneratedSpecs,
} from '@air/db';
import { defaultConfig, Plan } from '@air/shared';
import { runPlanJob, resolveInside, webBase, type JobDeps } from '../src/jobs.ts';
import { ScriptedLlmClient } from '../src/llm/scripted.ts';
import { runSpecsJob } from '../src/specgen/job.ts';
import { DbRecorder } from '../src/run/db-recorder.ts';
import { executeRun } from '../src/run/execute.ts';
import type { RunController } from '../src/run/controller.ts';
import { makeRepo } from './git-fixture.ts';
import { DEMO_SETUP, DEMO_URL, demoPlan, demoScript, ensureDemoTarget, testConfig } from './helpers.ts';

const plan = Plan.parse(
  JSON.parse(readFileSync(new URL('../fixtures/demo-plan.json', import.meta.url), 'utf8')),
);
const repo = makeRepo({
  base: { 'src/routes/+page.svelte': '<h1>Home</h1>\n' },
  head: { 'src/routes/notes/+page.svelte': '<h1>Notes</h1>\n' },
});
let h: Awaited<ReturnType<typeof createTestDb>>;
const enqueued: { name: string; data: unknown }[] = [];
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const deps = (llm: ScriptedLlmClient): JobDeps => ({
  db: h.db,
  gh: null,
  storage: null,
  llm,
  plannerModel: 'claude-opus-5-5',
  executorModel: 'claude-sonnet-5-5',
  serverFeatures: false,
  orchestratorUrl: 'http://127.0.0.1:1',
  workerSecret: 'w'.repeat(32),
  secretsKey: 'a'.repeat(64),
  headless: true,
  dashboardUrl: 'http://localhost:5180',
  githubApiBase: 'https://api.github.com',
  enqueue: async (name, data) => enqueued.push({ name, data }),
  log: silent,
  cloneUrlFor: () => repo.url,
});

let stopDemo: () => void;
beforeAll(async () => {
  h = await createTestDb('jobs');
  stopDemo = await ensureDemoTarget();
}, 60_000);
afterAll(async () => {
  stopDemo?.();
  await h?.close();
  rmSync(repo.dir, { recursive: true, force: true });
});

async function newRun(config = defaultConfig()) {
  const r = await upsertRepo(h.db, { owner: 'acme', name: 'notes' });
  return createRun(h.db, {
    repoId: r.id,
    branch: 'feat/notes',
    headSha: repo.headSha,
    previewUrl: DEMO_URL,
    trigger: 'webhook',
    config,
    status: 'pending_preview',
    meta: { clickupTaskIds: ['abc123'] },
  });
}

describe('helpers', () => {
  it('derives the git web base and keeps setup scripts inside the checkout', () => {
    expect(webBase('https://api.github.com')).toBe('https://github.com');
    expect(webBase('https://ghe.acme.io/api/v3')).toBe('https://ghe.acme.io');
    expect(resolveInside('/tmp/x', 'e2e/auth.ts')).toBe('/tmp/x/e2e/auth.ts');
    expect(() => resolveInside('/tmp/x', '../../etc/passwd')).toThrow(/outside/);
  });
});

describe('plan_run job', () => {
  it('checks out, diffs, plans and waits for approval', async () => {
    const run = await newRun();
    const llm = new ScriptedLlmClient({ planner: plan, scenarios: {} });
    await runPlanJob(deps(llm), run.id);
    const after = await getRun(h.db, run.id);
    expect(after?.status).toBe('awaiting_plan_approval');
    expect(after?.baseSha).toBe(repo.baseSha);
    expect(after?.meta.changedFiles).toEqual([
      { path: 'src/routes/notes/+page.svelte', status: 'A', kind: 'ui' },
    ]);
    expect(after?.meta.routeHints).toEqual(['/notes (SvelteKit page)']);
    expect(after?.costUsd).toBeGreaterThan(0);
    const p = await latestPlan(h.db, run.id);
    expect(p).toMatchObject({ version: 1, source: 'ai' });
    const prompt = JSON.stringify(llm.requests[0]?.messages[0]);
    expect(prompt).toContain('src/routes/notes/+page.svelte');
    expect(prompt).toContain('abc123');
  });

  it('queues execution directly when plan approval is off', async () => {
    const cfg = defaultConfig();
    cfg.review.requirePlanApproval = false;
    const run = await newRun(cfg);
    enqueued.length = 0;
    await runPlanJob(deps(new ScriptedLlmClient({ planner: plan, scenarios: {} })), run.id);
    expect((await getRun(h.db, run.id))?.status).toBe('queued');
    expect((await listFeatures(h.db, run.id)).length).toBe(plan.features.length);
    expect(enqueued).toEqual([{ name: 'execute_run', data: { runId: run.id } }]);
  });

  it('marks the run failed when the planner keeps returning invalid plans', async () => {
    const run = await newRun();
    await expect(
      runPlanJob(deps(new ScriptedLlmClient({ plannerTurns: ['{}'], scenarios: {} })), run.id),
    ).rejects.toThrow();
    const after = await getRun(h.db, run.id);
    expect(after?.status).toBe('failed');
    expect(after?.error).toMatch(/Planning failed/);
  });
});

let recordedRunId = '';
describe('DbRecorder', () => {
  it('persists features, scenarios and actions as the run goes', async () => {
    const run = await newRun();
    const p = demoPlan();
    await savePlan(h.db, run.id, p, 'human', 'rev');
    await materializePlan(h.db, run.id, p);
    const recorder = new DbRecorder(h.db, run.id, null, null);
    let ctl: RunController | undefined;
    const res = await executeRun({
      runId: run.id,
      config: testConfig(),
      plan: p,
      previewUrl: DEMO_URL,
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
    expect(res.error).toBeUndefined();
    expect(res.end).toBe('awaiting_review');
    const scenarios = await listScenarios(h.db, run.id);
    expect(scenarios.length).toBeGreaterThanOrEqual(p.scenarios.length);
    expect(scenarios.every((s) => s.status !== 'pending' && s.aiVerdict)).toBe(true);
    const actions = await listActions(
      h.db,
      scenarios.map((s) => s.id),
    );
    expect(actions.length).toBeGreaterThan(5);
    expect(actions.some((a) => a.requiresApproval && a.decision === 'approved')).toBe(true);
    const features = await listFeatures(h.db, run.id);
    expect(features.every((f) => f.status !== 'pending')).toBe(true);
    expect((await getRun(h.db, run.id))?.costUsd).toBeGreaterThan(0);
    recordedRunId = run.id;
  }, 120_000);

  it('dismisses only draft AI suggestions on the given scenarios (a passing re-run supersedes them)', async () => {
    const recorder = new DbRecorder(h.db, recordedRunId, null, null);
    const [s0, s1] = await listScenarios(h.db, recordedRunId);
    const base = { actionId: null, attempt: 1, kind: 'bug', severity: 'major', screenshotKey: null } as const;
    const stale = await recorder.createFeedback({
      ...base,
      featureId: s0!.featureId,
      scenarioId: s0!.id,
      body: 'old',
      source: 'ai_suggestion',
      state: 'draft',
      author: 'ai',
    });
    const human = await recorder.createFeedback({
      ...base,
      featureId: s0!.featureId,
      scenarioId: s0!.id,
      body: 'mine',
      source: 'human',
      state: 'accepted',
      author: 'me',
    });
    const other = await recorder.createFeedback({
      ...base,
      featureId: s1!.featureId,
      scenarioId: s1!.id,
      body: 'other',
      source: 'ai_suggestion',
      state: 'draft',
      author: 'ai',
    });
    const out = await recorder.dismissSuggestions([s0!.id]);
    expect(out.map((f) => f.id)).toEqual([stale.id]);
    const byId = new Map((await listFeedback(h.db, recordedRunId)).map((f) => [f.id, f.state]));
    expect(byId.get(stale.id)).toBe('dismissed');
    expect(byId.get(human.id)).toBe('accepted');
    expect(byId.get(other.id)).toBe('draft');
    expect(await recorder.dismissSuggestions([])).toEqual([]);
  });
});

describe('generate_specs job', () => {
  it('turns accepted scenarios into verified specs (no PR without the GitHub App)', async () => {
    const runId = recordedRunId;
    expect(runId).not.toBe('');
    for (const f of await listFeatures(h.db, runId))
      await updateFeature(h.db, f.id, {
        outcome: f.planFeatureId === 'settings' ? 'changes_requested' : 'accepted',
      });
    const state = await runSpecsJob(deps(new ScriptedLlmClient({ scenarios: {} })), runId, {
      resolveSetup: async () => ({ path: DEMO_SETUP }),
    });
    expect(state).toMatchObject({
      status: 'done',
      total: 4,
      verified: 4,
      prSkipped: 'GitHub is not connected (GitHub App or a GitHub connection)',
    });
    const specs = await listGeneratedSpecs(h.db, runId);
    expect(specs.map((s) => s.planScenarioId)).toEqual([
      'create-note',
      'create-note-requires-title',
      'edit-note',
      'delete-note',
    ]);
    expect(specs.every((s) => s.verified && s.path.startsWith('e2e/ai-generated/'))).toBe(true);
    expect((await getRun(h.db, runId))?.meta.specs?.status).toBe('done');
  }, 180_000);
});
