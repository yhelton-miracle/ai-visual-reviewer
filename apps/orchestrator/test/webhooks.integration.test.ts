import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FastifyInstance } from 'fastify';
import {
  createApiToken,
  createTestDb,
  findRunBySha,
  getRepoByName,
  getRun,
  savePlan,
  setRunStatus,
  type Queue,
} from '@air/db';
import { GithubApp } from '@air/github';
import type { Plan } from '@air/shared';
import { buildApp } from '../src/app.ts';
import { drainWebhooks } from '../src/github/webhooks.ts';

const API = 'https://gh.test';
const SECRET = 'hook-secret';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const checkCalls: { method: string; body: Record<string, unknown> }[] = [];
let configYaml: string | null = 'version: 1\napp:\n  baseBranch: main\n';
const gh = setupServer(
  http.post(`${API}/app/installations/:id/access_tokens`, () =>
    HttpResponse.json({ token: 'ghs_x', expires_at: new Date(Date.now() + 3600e3).toISOString() }),
  ),
  http.get(`${API}/repos/:o/:r/contents/:path`, () =>
    configYaml === null
      ? HttpResponse.json({ message: 'Not Found' }, { status: 404 })
      : HttpResponse.json({
          type: 'file',
          encoding: 'base64',
          content: Buffer.from(configYaml).toString('base64'),
        }),
  ),
  http.get(`${API}/repos/:o/:r/pulls`, () => HttpResponse.json([])),
  http.post(`${API}/repos/:o/:r/check-runs`, async ({ request }) => {
    checkCalls.push({ method: 'POST', body: (await request.json()) as Record<string, unknown> });
    return HttpResponse.json({ id: 900 + checkCalls.length });
  }),
  http.patch(`${API}/repos/:o/:r/check-runs/:id`, async ({ request }) => {
    checkCalls.push({ method: 'PATCH', body: (await request.json()) as Record<string, unknown> });
    return HttpResponse.json({ id: 1 });
  }),
);

const sent: { name: string; data: unknown }[] = [];
const queue = {
  send: async (name: string, data: unknown) => {
    sent.push({ name, data });
    return 'job';
  },
  stop: async () => {},
} as unknown as Queue;

const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: 'shop.acme.com,*.prod.acme.com',
};

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;

const repository = { name: 'shop', owner: { login: 'acme' } };
const installation = { id: 42 };

async function hook(event: string, payload: unknown, opts: { delivery?: string; badSig?: boolean } = {}) {
  const body = JSON.stringify(payload);
  const sig = opts.badSig ? 'sha256=00' : `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
  const res = await app.inject({
    method: 'POST',
    url: '/webhooks/github',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': opts.delivery ?? randomUUID(),
      'x-hub-signature-256': sig,
    },
    payload: body,
  });
  await drainWebhooks();
  return res;
}

beforeAll(async () => {
  gh.listen({ onUnhandledFrame: 'error' });
  h = await createTestDb('hooks');
  ({ app } = await buildApp({
    env,
    db: h.db,
    logger: false,
    queue,
    gh: new GithubApp({ appId: '1', privateKey, webhookSecret: SECRET, apiBase: API }),
  }));
});
afterEach(() => {
  checkCalls.length = 0;
  sent.length = 0;
  configYaml = 'version: 1\napp:\n  baseBranch: main\n';
});
afterAll(async () => {
  await app?.close();
  await h?.close();
  gh.close();
});

describe('POST /webhooks/github', () => {
  it('rejects bad signatures with 401', async () => {
    const res = await hook('push', { ref: 'refs/heads/x' }, { badSig: true });
    expect(res.statusCode).toBe(401);
  });

  it('dedupes deliveries', async () => {
    const delivery = randomUUID();
    expect((await hook('ping', { zen: 'hi' }, { delivery })).statusCode).toBe(202);
    const again = await hook('ping', { zen: 'hi' }, { delivery });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ duplicate: true });
  });

  it('push creates a pending run with a check run; base branch is skipped', async () => {
    await hook('push', {
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      repository,
      installation,
      commits: [],
    });
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    expect(repo?.installationId).toBe(42);
    expect(await findRunBySha(h.db, repo!.id, 'a'.repeat(40))).toBeUndefined();

    await hook('push', {
      ref: 'refs/heads/feat/cart',
      after: 'b'.repeat(40),
      repository,
      installation,
      commits: [{ message: 'CU-abc123 add cart' }],
    });
    const run = await findRunBySha(h.db, repo!.id, 'b'.repeat(40));
    expect(run).toMatchObject({ status: 'pending_preview', branch: 'feat/cart', checkRunId: 901 });
    expect(run?.meta.clickupTaskIds).toEqual(['abc123']);
    expect(checkCalls[0]?.body).toMatchObject({ head_sha: 'b'.repeat(40), status: 'queued' });
  });

  it('a pull_request for the same sha attaches the PR instead of creating a second run', async () => {
    await hook('pull_request', {
      action: 'opened',
      repository,
      installation,
      pull_request: {
        number: 7,
        title: 'Cart',
        body: 'Adds a cart',
        head: { ref: 'feat/cart', sha: 'b'.repeat(40) },
        base: { sha: 'c'.repeat(40) },
      },
    });
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const run = await findRunBySha(h.db, repo!.id, 'b'.repeat(40));
    expect(run).toMatchObject({ prNumber: 7, baseSha: 'c'.repeat(40) });
    expect(checkCalls).toHaveLength(0);
  });

  it('invalid .ai-review.yml falls back to defaults with a warning', async () => {
    configYaml = 'version: 99\n';
    await hook('push', {
      ref: 'refs/heads/feat/bad',
      after: 'd'.repeat(40),
      repository,
      installation,
      commits: [],
    });
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const run = await findRunBySha(h.db, repo!.id, 'd'.repeat(40));
    expect(run?.meta.warnings?.[0]).toMatch(/invalid/);
  });

  it('deployment_status success sets the preview URL and enqueues planning', async () => {
    await hook('deployment_status', {
      repository,
      installation,
      deployment: { sha: 'b'.repeat(40), environment: 'Preview' },
      deployment_status: { state: 'success', environment_url: 'https://cart-preview.vercel.app' },
    });
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const run = await findRunBySha(h.db, repo!.id, 'b'.repeat(40));
    expect(run?.previewUrl).toBe('https://cart-preview.vercel.app');
    expect(sent).toEqual([{ name: 'plan_run', data: { runId: run!.id } }]);
  });

  it('refuses denylisted production URLs', async () => {
    await hook('push', {
      ref: 'refs/heads/feat/prod',
      after: 'e'.repeat(40),
      repository,
      installation,
      commits: [],
    });
    await hook('deployment_status', {
      repository,
      installation,
      deployment: { sha: 'e'.repeat(40), environment: 'Preview' },
      deployment_status: { state: 'success', environment_url: 'https://www.prod.acme.com' },
    });
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const run = await findRunBySha(h.db, repo!.id, 'e'.repeat(40));
    expect(run?.status).toBe('failed');
    expect(sent).toHaveLength(0);
  });

  it('check_run rerun creates a fresh run for a finished commit', async () => {
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const prev = await findRunBySha(h.db, repo!.id, 'b'.repeat(40));
    await setRunStatus(h.db, prev!.id, 'completed');
    await hook('check_run', {
      action: 'requested_action',
      repository,
      installation,
      requested_action: { identifier: 'rerun' },
      check_run: { head_sha: 'b'.repeat(40) },
    });
    const next = await findRunBySha(h.db, repo!.id, 'b'.repeat(40), ['pending_preview', 'planning']);
    expect(next && next.id).not.toBe(prev!.id);
    expect(sent.at(-1)).toEqual({ name: 'plan_run', data: { runId: next!.id } });
  });
});

describe('POST /api/runs', () => {
  it('requires a repo token and starts a run', async () => {
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const token = await createApiToken(h.db, repo!.id, 'ci');
    const body = { branch: 'feat/api', sha: 'f'.repeat(40), previewUrl: 'https://pr-9.preview.dev' };
    expect((await app.inject({ method: 'POST', url: '/api/runs', payload: body })).statusCode).toBe(401);
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: body,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(201);
    const run = await getRun(h.db, res.json<{ runId: string }>().runId);
    expect(run).toMatchObject({ trigger: 'api', previewUrl: 'https://pr-9.preview.dev' });
    expect(sent).toEqual([{ name: 'plan_run', data: { runId: run!.id } }]);
  });
});

describe('plan endpoints', () => {
  const auth = { authorization: `Bearer ${'i'.repeat(32)}` };
  const plan: Plan = {
    summary: 'Cart',
    features: [
      {
        id: 'cart',
        title: 'Cart',
        description: 'Add to cart',
        whatChanged: ['New button'],
        howWeTest: 'Click it',
        reviewerChecklist: ['Badge updates'],
        outOfScope: [],
        clickupTaskIds: [],
        relatedFiles: [],
      },
    ],
    scenarios: [
      {
        id: 'add',
        featureId: 'cart',
        title: 'Add item',
        rationale: 'core',
        startPath: '/',
        steps: ['click add'],
        expected: ['badge shows 1'],
        risk: 'high',
        relatedFiles: [],
      },
    ],
  };

  it('returns the plan, validates edits and approves', async () => {
    const repo = await getRepoByName(h.db, 'acme', 'shop');
    const run = await findRunBySha(h.db, repo!.id, 'f'.repeat(40));
    await setRunStatus(h.db, run!.id, 'awaiting_plan_approval');
    await savePlan(h.db, run!.id, plan, 'ai');

    const got = await app.inject({ url: `/internal/runs/${run!.id}/plan`, headers: auth });
    expect(got.json()).toMatchObject({ version: 1, source: 'ai', editable: true, minutes: { cart: 1 } });

    const bad = await app.inject({
      method: 'PUT',
      url: `/internal/runs/${run!.id}/plan`,
      headers: auth,
      payload: { plan: { ...plan, scenarios: [] }, login: 'rev' },
    });
    expect(bad.statusCode).toBe(422);

    const ok = await app.inject({
      method: 'PUT',
      url: `/internal/runs/${run!.id}/plan`,
      headers: auth,
      payload: { plan, approve: true, login: 'rev' },
    });
    expect(ok.json()).toEqual({ version: 2, status: 'queued' });
    expect((await getRun(h.db, run!.id))?.status).toBe('queued');
    expect(sent).toEqual([{ name: 'execute_run', data: { runId: run!.id } }]);
  });
});
