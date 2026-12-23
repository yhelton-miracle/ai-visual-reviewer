import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FastifyInstance } from 'fastify';
import {
  appendEvent,
  createRun,
  createTestDb,
  insertAction,
  listScenarios,
  materializePlan,
  savePlan,
  updateAction,
  updateRun,
  updateScenario,
  upsertRepo,
  type Storage,
} from '@air/db';
import { GithubApp } from '@air/github';
import { defaultConfig, type Plan, type RunReport } from '@air/shared';
import { buildApp } from '../src/app.ts';

const API = 'https://gh.test';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const gh: { method: string; path: string; body: Record<string, unknown> }[] = [];
const server = setupServer(
  http.post(`${API}/app/installations/:id/access_tokens`, () =>
    HttpResponse.json({ token: 't', expires_at: new Date(Date.now() + 3600e3).toISOString() }),
  ),
  http.patch(`${API}/repos/:o/:r/check-runs/:id`, async ({ request }) => {
    gh.push({ method: 'PATCH', path: 'check', body: (await request.json()) as Record<string, unknown> });
    return HttpResponse.json({ id: 1 });
  }),
  http.get(`${API}/repos/:o/:r/issues/:n/comments`, () => HttpResponse.json([])),
  http.post(`${API}/repos/:o/:r/issues/:n/comments`, async ({ request }) => {
    gh.push({ method: 'POST', path: 'comment', body: (await request.json()) as Record<string, unknown> });
    return HttpResponse.json({ id: 9, html_url: 'https://gh/c/9' });
  }),
);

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
const storage = { url: async (k: string) => `https://s3.test/${k}?sig=1` } as unknown as Storage;

const plan: Plan = {
  summary: 's',
  features: [
    {
      id: 'f',
      title: 'Notes',
      description: 'd',
      whatChanged: [],
      howWeTest: '',
      reviewerChecklist: ['x'],
      outOfScope: [],
      clickupTaskIds: [],
      relatedFiles: [],
    },
  ],
  scenarios: [
    {
      id: 'a',
      featureId: 'f',
      title: 'Create',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'low',
      relatedFiles: [],
    },
    {
      id: 'b',
      featureId: 'f',
      title: 'Delete',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'high',
      relatedFiles: [],
    },
  ],
};

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let runId: string;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  h = await createTestDb('report');
  ({ app } = await buildApp({
    env,
    db: h.db,
    logger: false,
    storage,
    gh: new GithubApp({ appId: '1', privateKey, webhookSecret: 'x', apiBase: API }),
  }));
  const repo = await upsertRepo(h.db, { owner: 'acme', name: 'shop', installationId: 3 });
  const run = await createRun(h.db, {
    repoId: repo.id,
    branch: 'b',
    headSha: 'abc1234',
    prNumber: 7,
    trigger: 'webhook',
    config: defaultConfig(),
    status: 'awaiting_review',
  });
  runId = run.id;
  await updateRun(h.db, runId, { checkRunId: 55 });
  await savePlan(h.db, runId, plan, 'human', 'rev');
  await materializePlan(h.db, runId, plan);
  const [sa, sb] = await listScenarios(h.db, runId);
  await updateScenario(h.db, sa!.id, {
    status: 'passed',
    aiVerdict: { verdict: 'pass', summary: 'ok', observations: [], checks: [] },
    traceKey: `runs/${runId}/scenarios/${sa!.id}/trace.zip`,
  });
  await updateScenario(h.db, sb!.id, {
    status: 'failed',
    aiVerdict: {
      verdict: 'fail',
      summary: 'not deleted',
      observations: [],
      checks: [{ kind: 'text', expected: 'gone', actual: 'still there', pass: false }],
    },
  });
  const act = await insertAction(h.db, { scenarioId: sa!.id, seq: 1, tool: 'click', args: {}, reason: 'go' });
  await updateAction(h.db, act.id, { ok: true, shotAfterKey: `runs/${runId}/shots/1.jpg` });
  await appendEvent(h.db, runId, 'log.console', { level: 'error', text: 'boom', scenarioId: sb!.id });
  await appendEvent(h.db, runId, 'log.console', {
    level: 'error',
    text: 'evil',
    scenarioId: sb!.id,
    url: 'x',
  });
});
afterAll(async () => {
  await app?.close();
  await h?.close();
  server.close();
});

const settle = () => new Promise((r) => setTimeout(r, 300));

describe('report', () => {
  it('returns scenarios, actions, presigned artifacts and logs', async () => {
    const res = await app.inject({ url: `/internal/runs/${runId}/report`, headers: auth });
    expect(res.statusCode).toBe(200);
    const r = res.json<RunReport>();
    expect(r.scenarios).toHaveLength(2);
    const a = r.scenarios.find((s) => s.title === 'Create')!;
    expect(a.traceUrl).toMatch(/^https:\/\/s3\.test\/runs\/.*trace\.zip\?sig=1$/);
    expect(a.actions[0]?.shotAfter).toContain('shots/1.jpg');
    expect(r.scenarios.find((s) => s.title === 'Delete')?.logs.map((l) => l.text)).toEqual(['boom', 'evil']);
    expect(r.plan?.features[0]?.title).toBe('Notes');
  });

  it('records human verdicts and mirrors the conclusion on GitHub', async () => {
    const r = (await app.inject({ url: `/internal/runs/${runId}/report`, headers: auth })).json<RunReport>();
    const del = r.scenarios.find((s) => s.title === 'Delete')!;

    const bulk = await app.inject({
      method: 'POST',
      url: `/internal/runs/${runId}/verdicts/accept-ai-passed`,
      headers: auth,
      payload: { login: 'rev' },
    });
    expect(bulk.json()).toEqual({ updated: 1 });
    await settle();
    expect(gh.find((c) => c.path === 'check')?.body).toMatchObject({ conclusion: 'failure' });

    gh.length = 0;
    const v = await app.inject({
      method: 'POST',
      url: `/internal/runs/${runId}/scenarios/${del.id}/verdict`,
      headers: auth,
      payload: { verdict: 'pass', note: 'flaky selector', login: 'rev' },
    });
    expect(v.json()).toMatchObject({ humanVerdict: 'pass', humanNote: 'flaky selector' });
    await settle();
    expect(gh.find((c) => c.path === 'check')?.body).toMatchObject({
      conclusion: 'success',
      details_url: `http://localhost:5180/runs/${runId}/report`,
    });
    expect(String(gh.find((c) => c.path === 'comment')?.body.body)).toContain('<!-- ai-visual-review -->');
  });
});
