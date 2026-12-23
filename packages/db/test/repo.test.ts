import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultConfig, type Plan } from '@air/shared';
import {
  appendEvent,
  cancelOlderRuns,
  createRun,
  createTestDb,
  decryptSecret,
  encryptSecret,
  insertAction,
  insertFeedback,
  listEvents,
  listFeatures,
  listRepoSecretNames,
  listScenarios,
  loadRepoSecrets,
  materializePlan,
  savePlan,
  setRepoSecret,
  toFeatureView,
  toScenarioView,
  upsertRepo,
  addRunUsage,
  latestPlan,
} from '../src/index.ts';

const KEY = 'a'.repeat(64);
let h: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  h = await createTestDb('dbtest');
});
afterAll(async () => {
  await h?.close();
});

const plan: Plan = {
  summary: 's',
  features: [
    {
      id: 'a',
      title: 'A',
      description: 'd',
      whatChanged: [],
      howWeTest: 'h',
      reviewerChecklist: ['x', 'y'],
      outOfScope: [],
      clickupTaskIds: ['CU1'],
      relatedFiles: [],
    },
    {
      id: 'b',
      title: 'B',
      description: 'd',
      whatChanged: [],
      howWeTest: 'h',
      reviewerChecklist: ['z'],
      outOfScope: [],
      clickupTaskIds: [],
      relatedFiles: [],
    },
  ],
  scenarios: [
    {
      id: 's1',
      featureId: 'a',
      title: 'S1',
      rationale: '',
      startPath: '/',
      steps: ['x'],
      expected: ['y'],
      risk: 'low',
      relatedFiles: [],
    },
    {
      id: 's2',
      featureId: 'b',
      title: 'S2',
      rationale: '',
      startPath: '/',
      steps: ['x'],
      expected: ['y'],
      risk: 'high',
      relatedFiles: [],
    },
  ],
};

describe('db helpers', () => {
  it('creates runs, plans, features, scenarios, actions, events, feedback', async () => {
    const repo = await upsertRepo(h.db, { owner: 'acme', name: 'app' });
    const again = await upsertRepo(h.db, { owner: 'acme', name: 'app', installationId: 7 });
    expect(again.id).toBe(repo.id);
    expect(again.installationId).toBe(7);

    const run = await createRun(h.db, {
      repoId: repo.id,
      branch: 'feat',
      headSha: 'abc',
      trigger: 'manual',
      config: defaultConfig(),
    });
    expect(run.status).toBe('pending_preview');
    const v1 = await savePlan(h.db, run.id, plan, 'ai');
    const v2 = await savePlan(h.db, run.id, plan, 'human', 'me');
    expect([v1.version, v2.version]).toEqual([1, 2]);
    expect((await latestPlan(h.db, run.id))?.approvedBy).toBe('me');

    await materializePlan(h.db, run.id, plan);
    await materializePlan(h.db, run.id, plan); // idempotent
    const feats = await listFeatures(h.db, run.id);
    expect(feats.map((f) => f.planFeatureId)).toEqual(['a', 'b']);
    expect(toFeatureView(feats[0]!).checklist).toEqual([
      { item: 'x', state: 'unset' },
      { item: 'y', state: 'unset' },
    ]);
    expect(feats[0]!.clickupTaskIds).toEqual(['CU1']);
    const scs = await listScenarios(h.db, run.id);
    expect(scs).toHaveLength(2);
    expect(scs[1]!.featureId).toBe(feats[1]!.id);
    expect(toScenarioView(scs[0]!).aiVerdict).toBeNull();

    const a = await insertAction(h.db, {
      scenarioId: scs[0]!.id,
      seq: 1,
      tool: 'click',
      args: { ref: 'e1-1' },
      reason: 'r',
    });
    expect(a.decision).toBeNull();
    await appendEvent(h.db, run.id, 'control', { cmd: 'play' }, 'me');
    expect((await listEvents(h.db, run.id))[0]?.actor).toBe('me');
    const fb = await insertFeedback(h.db, {
      runId: run.id,
      featureId: feats[0]!.id,
      kind: 'bug',
      severity: 'major',
      body: 'b',
      author: 'me',
    });
    expect(fb.state).toBe('accepted');
    expect(await addRunUsage(h.db, run.id, 1000, 200, 0.25)).toBeCloseTo(0.25);
  });

  it('cancels older unfinished runs on the same branch', async () => {
    const repo = await upsertRepo(h.db, { owner: 'acme', name: 'cancel' });
    const old = await createRun(h.db, {
      repoId: repo.id,
      branch: 'x',
      headSha: '1',
      trigger: 'webhook',
      config: defaultConfig(),
      status: 'running',
    });
    const fresh = await createRun(h.db, {
      repoId: repo.id,
      branch: 'x',
      headSha: '2',
      trigger: 'webhook',
      config: defaultConfig(),
    });
    expect(await cancelOlderRuns(h.db, repo.id, 'x', fresh.id)).toEqual([old.id]);
  });

  it('encrypts secrets with AES-256-GCM and never lists values', async () => {
    const blob = encryptSecret('hunter2', KEY);
    expect(blob.toString('utf8')).not.toContain('hunter2');
    expect(decryptSecret(blob, KEY)).toBe('hunter2');
    expect(() => decryptSecret(blob, 'b'.repeat(64))).toThrow();
    const repo = await upsertRepo(h.db, { owner: 'acme', name: 'secrets' });
    await setRepoSecret(h.db, repo.id, 'TEST_USER_PASSWORD', 'p1', KEY);
    await setRepoSecret(h.db, repo.id, 'TEST_USER_PASSWORD', 'p2', KEY);
    expect(await listRepoSecretNames(h.db, repo.id)).toEqual(['TEST_USER_PASSWORD']);
    expect((await loadRepoSecrets(h.db, repo.id, KEY)).get('TEST_USER_PASSWORD')).toBe('p2');
  });
});
