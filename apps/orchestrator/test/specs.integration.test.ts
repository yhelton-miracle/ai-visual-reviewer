import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  createRun,
  createTestDb,
  getRun,
  insertScenario,
  listFeatures,
  materializePlan,
  replaceGeneratedSpecs,
  savePlan,
  setRunStatus,
  updateFeature,
  upsertRepo,
  type Queue,
} from '@air/db';
import { defaultConfig, Plan, type SpecsView } from '@air/shared';
import { buildApp } from '../src/app.ts';

const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: '',
};
const auth = { authorization: `Bearer ${'i'.repeat(32)}` };
const sent: { name: string; data: unknown }[] = [];
const queue = {
  send: async (name: string, data: unknown) => {
    sent.push({ name, data });
    return 'job';
  },
} as unknown as Queue;

const plan = Plan.parse(
  JSON.parse(readFileSync(new URL('../../worker/fixtures/demo-plan.json', import.meta.url), 'utf8')),
);

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let runId: string;
const api = (method: 'GET' | 'POST', payload?: object) =>
  app.inject({
    method,
    url: `/internal/runs/${runId}/specs`,
    headers: auth,
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  h = await createTestDb('specs');
  ({ app } = await buildApp({ env, db: h.db, logger: false, queue }));
  const repo = await upsertRepo(h.db, { owner: 'acme', name: 'shop' });
  const run = await createRun(h.db, {
    repoId: repo.id,
    branch: 'feat/notes',
    headSha: 'abc1234def',
    trigger: 'webhook',
    config: defaultConfig(),
    status: 'running',
  });
  runId = run.id;
  await savePlan(h.db, runId, plan, 'human', 'rev');
  await materializePlan(h.db, runId, plan);
});
afterAll(async () => {
  await app?.close();
  await h?.close();
});

describe('generate regression specs (Phase 7)', () => {
  it('refuses while the run is still testing, and without approved scenarios', async () => {
    expect((await api('POST', { login: 'yuki' })).statusCode).toBe(409);
    await setRunStatus(h.db, runId, 'awaiting_review');
    const res = await api('POST', { login: 'yuki' });
    expect(res.statusCode).toBe(422);
    expect((await api('GET')).json<SpecsView>()).toMatchObject({ state: null, specs: [], eligible: 0 });
  });

  it('queues generation once a feature is accepted, and blocks a double click', async () => {
    const f = (await listFeatures(h.db, runId)).find((x) => x.planFeatureId === 'notes-create');
    await updateFeature(h.db, f!.id, { outcome: 'accepted', status: 'done' });
    const sc = await insertScenario(h.db, {
      runId,
      featureId: f!.id,
      planScenarioId: 'create-note',
      attempt: 2, // a re-run after the pending row materializePlan created
      ord: 0,
      title: 'Create a note',
      status: 'passed',
    });
    const res = await api('POST', { login: 'yuki' });
    expect(res.statusCode).toBe(202);
    expect(sent).toEqual([{ name: 'generate_specs', data: { runId } }]);
    expect((await getRun(h.db, runId))?.meta.specs).toMatchObject({ status: 'queued', requestedBy: 'yuki' });
    expect((await api('POST', { login: 'yuki' })).statusCode).toBe(409);

    await replaceGeneratedSpecs(h.db, runId, [
      { scenarioId: sc.id, path: 'e2e/ai-generated/create-note.spec.ts', code: 'test()', verified: true },
    ]);
    const view = (await api('GET')).json<SpecsView>();
    expect(view.eligible).toBe(1);
    expect(view.specs).toMatchObject([
      { planScenarioId: 'create-note', verified: true, title: 'Create a note' },
    ]);
  });
});
