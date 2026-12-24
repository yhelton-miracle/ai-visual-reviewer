import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FastifyInstance } from 'fastify';
import {
  createRun,
  createTestDb,
  insertFeedback,
  listFeatures,
  materializePlan,
  savePlan,
  updateFeature,
  updateRun,
  upsertRepo,
  type Storage,
} from '@air/db';
import { GithubApp } from '@air/github';
import {
  parseConfigObject,
  type Destinations,
  type FeatureView,
  type FeedbackView,
  type Plan,
  type ReviewState,
} from '@air/shared';
import { buildApp } from '../src/app.ts';
import { ClickupClient, SlackClient } from '../src/review/integrations.ts';
import { retryAfterMs } from '../src/review/http.ts';

const GH = 'https://gh.test';
const SLACK = 'https://slack.test/api';
const CU = 'https://cu.test/api/v2';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

type Call = { api: string; method: string; path: string; body: Record<string, unknown> };
const calls: Call[] = [];
/** Per-test failure injection: returns a Response to short-circuit, or undefined. */
let inject: (c: Call) => Response | undefined = () => undefined;
const ghComments: { id: number; body: string }[] = [];
let slackTs = 0;
let cuId = 0;

const rec = async (api: string, request: Request, path: string) => {
  const text = await request.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  const c = { api, method: request.method, path, body };
  calls.push(c);
  return { c, injected: inject(c) };
};

const server = setupServer(
  http.post(`${GH}/app/installations/:id/access_tokens`, () =>
    HttpResponse.json({ token: 't', expires_at: new Date(Date.now() + 3600e3).toISOString() }),
  ),
  http.get(`${GH}/repos/:o/:r/issues/:n/comments`, () => HttpResponse.json(ghComments)),
  http.post(`${GH}/repos/:o/:r/issues/:n/comments`, async ({ request }) => {
    const { c, injected } = await rec('github', request, 'comment.create');
    if (injected) return injected;
    const id = 100 + ghComments.length;
    ghComments.push({ id, body: String(c.body.body) });
    return HttpResponse.json({ id, html_url: `https://github.com/c/${id}` });
  }),
  http.patch(`${GH}/repos/:o/:r/issues/comments/:id`, async ({ request, params }) => {
    const { c } = await rec('github', request, 'comment.update');
    const cm = ghComments.find((x) => x.id === Number(params.id));
    if (cm) cm.body = String(c.body.body);
    return HttpResponse.json({ id: Number(params.id), html_url: `https://github.com/c/${params.id}` });
  }),
  http.patch(`${GH}/repos/:o/:r/check-runs/:id`, async ({ request }) => {
    await rec('github', request, 'check');
    return HttpResponse.json({ id: 1 });
  }),
  http.post(`${SLACK}/:method`, async ({ request, params }) => {
    const { injected } = await rec('slack', request, String(params.method));
    if (injected) return injected;
    if (params.method === 'chat.postMessage')
      return HttpResponse.json({ ok: true, ts: `17000.${++slackTs}`, channel: 'C0123456789' });
    if (params.method === 'conversations.info')
      return HttpResponse.json({
        ok: true,
        channel: { id: 'C0123456789', name: 'qa-reviews', is_member: true },
      });
    if (params.method === 'chat.getPermalink')
      return HttpResponse.json({ ok: true, permalink: 'https://slack.test/p/1' });
    return HttpResponse.json({ ok: true });
  }),
  http.get(`${CU}/task/:id`, async ({ params }) =>
    params.id === 'missing1'
      ? HttpResponse.json({ err: 'Task not found', ECODE: 'ITEM_015' }, { status: 404 })
      : HttpResponse.json({
          id: params.id,
          name: `Task ${String(params.id)}`,
          url: `https://app.clickup.com/t/${String(params.id)}`,
          status: { status: 'in review' },
        }),
  ),
  http.post(`${CU}/task/:id/comment`, async ({ request, params }) => {
    const { injected } = await rec(
      'clickup',
      request,
      `comment:${String(params.id)}${new URL(request.url).search}`,
    );
    if (injected) return injected;
    return HttpResponse.json({ id: `cm${++cuId}` });
  }),
  http.put(`${CU}/comment/:id`, async ({ request, params }) => {
    await rec('clickup', request, `update:${String(params.id)}`);
    return HttpResponse.json({});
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
const puts: string[] = [];
const storage = {
  put: async (k: string) => void puts.push(k),
  url: async (k: string) => `https://s3.test/${k}?sig=1`,
} as unknown as Storage;
const noSleep = { sleep: async () => {} };

const feature = (id: string, title: string, clickupTaskIds: string[]) => ({
  id,
  title,
  description: 'd',
  whatChanged: [],
  howWeTest: '',
  reviewerChecklist: ['Looks right'],
  outOfScope: [],
  clickupTaskIds,
  relatedFiles: [],
});
const plan: Plan = {
  summary: 's',
  features: [feature('create', 'Create notes', ['abc1']), feature('settings', 'Settings', [])],
  scenarios: [
    {
      id: 'a',
      featureId: 'create',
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
      featureId: 'settings',
      title: 'Toggle',
      rationale: '',
      startPath: '/',
      steps: ['s'],
      expected: ['e'],
      risk: 'low',
      relatedFiles: [],
    },
  ],
};

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let runId: string;
let features: FeatureView[];

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({
    method,
    url: `/internal/runs/${runId}${url}`,
    headers: auth,
    ...(payload ? { payload } : {}),
  });

async function settled(): Promise<ReviewState> {
  for (let i = 0; i < 100; i++) {
    const s = (await api('GET', '/review')).json<ReviewState>();
    if (s.deliveries.length && s.deliveries.every((d) => d.status !== 'pending')) return s;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('deliveries did not settle');
}

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  h = await createTestDb('review');
  ({ app } = await buildApp({
    env,
    db: h.db,
    logger: false,
    storage,
    gh: new GithubApp({ appId: '1', privateKey, webhookSecret: 'x', apiBase: GH }),
    integrations: {
      slack: new SlackClient('xoxb-test', SLACK, noSleep),
      clickup: new ClickupClient('pk_test', CU, noSleep),
    },
  }));
  const repo = await upsertRepo(h.db, { owner: 'acme', name: 'shop', installationId: 3 });
  const config = parseConfigObject({
    version: 1,
    report: {
      clickup: { enabled: true, workspaceId: 'W1' },
      slack: { enabled: true, channel: 'C0123456789', mentionOnChangesRequested: ['U42'] },
    },
  });
  const run = await createRun(h.db, {
    repoId: repo.id,
    branch: 'feat/notes',
    headSha: 'abc1234def',
    prNumber: 7,
    trigger: 'webhook',
    config,
    status: 'awaiting_review',
  });
  runId = run.id;
  await updateRun(h.db, runId, { checkRunId: 55, meta: { prTitle: 'Notes', clickupTaskIds: ['XYZ-12'] } });
  await savePlan(h.db, runId, plan, 'human', 'rev');
  await materializePlan(h.db, runId, plan);
  for (const f of await listFeatures(h.db, runId))
    await updateFeature(h.db, f.id, { status: 'done', attempts: 1 });
  features = (await listFeatures(h.db, runId)).map(
    (f) => ({ ...f, checklist: [] }) as unknown as FeatureView,
  );
});
afterAll(async () => {
  server.close();
  await app?.close();
  await h?.close();
});
beforeEach(() => {
  calls.length = 0;
  inject = () => undefined;
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3]).toString('base64');

describe('feedback and submission (§5.22, §5.24)', () => {
  let humanId: string;

  it('creates, edits and deletes feedback; uploads the attached frame', async () => {
    const f1 = features[0]!;
    const res = await api('POST', '/feedback', {
      login: 'yuki',
      featureId: f1.id,
      kind: 'bug',
      body: 'Title vanishes <!channel> @here',
      screenshotJpegBase64: JPEG,
      videoTsMs: 4200,
    });
    expect(res.statusCode).toBe(201);
    const fb = res.json<FeedbackView>();
    humanId = fb.id;
    expect(fb.severity).toBe('major');
    expect(fb.videoTsMs).toBe(4200);
    expect(fb.screenshotKey).toMatch(/^https:\/\/s3\.test\/runs\/.+\/feedback\/.+\.jpg\?sig=1$/);
    expect(puts).toHaveLength(1);

    expect(
      (
        await api('POST', '/feedback', {
          login: 'yuki',
          kind: 'bug',
          body: 'x',
          screenshotJpegBase64: Buffer.from('png?').toString('base64'),
        })
      ).statusCode,
    ).toBe(400);

    const tmp = (
      await api('POST', '/feedback', { login: 'yuki', kind: 'question', body: 'temp' })
    ).json<FeedbackView>();
    expect(tmp.severity).toBe('minor');
    const patched = (
      await api('PATCH', `/feedback/${tmp.id}`, { login: 'yuki', severity: 'blocker', body: 'edited' })
    ).json<FeedbackView>();
    expect(patched).toMatchObject({ severity: 'blocker', body: 'edited' });
    expect((await api('DELETE', `/feedback/${tmp.id}`)).statusCode).toBe(204);
    expect((await api('GET', '/feedback')).json<FeedbackView[]>()).toHaveLength(1);
  });

  it('lists a still-running run as a submit issue instead of letting the submit fail', async () => {
    await updateRun(h.db, runId, { status: 'running' });
    const issues = (await api('POST', '/review/preview', { login: 'yuki' })).json<{
      issues: { code: string; message: string }[];
    }>().issues;
    expect(issues.find((i) => i.code === 'run_active')?.message).toMatch(/Go to final review/);
    expect((await api('POST', '/submit', { login: 'yuki' })).statusCode).toBe(409);
    await updateRun(h.db, runId, { status: 'awaiting_review' });
    const after = (await api('POST', '/review/preview', { login: 'yuki' })).json<{
      issues: { code: string }[];
    }>().issues;
    expect(after.map((i) => i.code)).not.toContain('run_active');
  });

  it('refuses to submit with draft AI suggestions or missing outcomes', async () => {
    await insertFeedback(h.db, {
      runId,
      featureId: features[1]!.id,
      kind: 'bug',
      severity: 'major',
      body: 'AI: toggle did not persist',
      source: 'ai_suggestion',
      state: 'draft',
      author: 'ai',
    });
    const res = await api('POST', '/submit', { login: 'yuki' });
    expect(res.statusCode).toBe(422);
    const codes = res.json<{ issues: { code: string }[] }>().issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['missing_outcome', 'draft_suggestions']));

    expect((await api('POST', '/feedback/dismiss-drafts', { login: 'yuki' })).json()).toEqual({ updated: 1 });
    await api('PATCH', `/features/${features[0]!.id}`, {
      login: 'yuki',
      outcome: 'changes_requested',
      checklist: [{ item: 'Looks right', state: 'not_confirmed' }],
    });
    await api('PATCH', `/features/${features[1]!.id}`, { login: 'yuki', outcome: 'accepted' });
  });

  it('resolves destinations against ClickUp and Slack', async () => {
    const d = (await api('GET', '/review/destinations')).json<Destinations>();
    expect(d.github).toMatchObject({ available: true, label: 'PR #7' });
    expect(d.slack).toMatchObject({
      available: true,
      label: '#qa-reviews',
      channelId: 'C0123456789',
      warnings: [],
    });
    expect(d.clickup.tasks.map((t) => [t.id, t.ok, t.name])).toEqual([
      ['abc1', true, 'Task abc1'],
      ['XYZ-12', true, 'Task XYZ-12'],
    ]);
  });

  it('delivers to all three, retrying 429 (Retry-After) and 5xx, escaping user text', async () => {
    let slack429 = true;
    let cu500 = true;
    inject = (c) => {
      if (c.api === 'slack' && c.path === 'chat.postMessage' && slack429) {
        slack429 = false;
        return new Response('', { status: 429, headers: { 'retry-after': '1' } });
      }
      if (c.api === 'clickup' && c.path.startsWith('comment:abc1') && cu500) {
        cu500 = false;
        return new Response('oops', { status: 502 });
      }
      return undefined;
    };
    const res = await api('POST', '/submit', { login: 'yuki', overallComment: 'Thanks! <@U999>' });
    expect(res.statusCode).toBe(201);
    const s = await settled();
    expect(s.submission?.version).toBe(1);
    expect(s.deliveries.map((d) => [d.target, d.status]).sort()).toEqual([
      ['clickup', 'sent'],
      ['clickup', 'sent'],
      ['github', 'sent'],
      ['slack', 'sent'],
    ]);

    // GitHub: marker comment + final check conclusion from feature outcomes.
    expect(ghComments).toHaveLength(1);
    expect(ghComments[0]!.body.startsWith('<!-- ai-visual-review -->')).toBe(true);
    expect(ghComments[0]!.body).not.toContain('<!channel>');
    const check = calls.find((c) => c.path === 'check')!;
    expect(check.body).toMatchObject({ status: 'completed', conclusion: 'failure' });

    // Slack: 429 retried, parent + one reply per feature, mention only because changes were requested.
    const posts = calls.filter((c) => c.api === 'slack' && c.path === 'chat.postMessage');
    expect(posts).toHaveLength(4); // 1 rate-limited + parent + 2 replies
    const json = JSON.stringify(posts.map((p) => p.body));
    expect(json).not.toContain('<!channel>');
    expect(json).not.toContain('<@U999>');
    expect(json).toContain('<@U42>');
    expect(posts.slice(2).every((p) => p.body.thread_ts === '17000.1')).toBe(true);

    // ClickUp: task abc1 gets only its feature; the custom id gets all with custom_task_ids.
    const cu = calls.filter((c) => c.api === 'clickup');
    expect(cu.map((c) => c.path)).toEqual([
      'comment:abc1',
      'comment:abc1',
      'comment:XYZ-12?custom_task_ids=true&team_id=W1',
    ]);
    expect(String(cu[1]!.body.comment_text)).toContain('Create notes');
    expect(String(cu[1]!.body.comment_text)).not.toContain('Settings');
    expect(String(cu[2]!.body.comment_text)).toContain('Settings');
    expect(String(cu[1]!.body.comment_text)).toContain(
      `http://localhost:5180/runs/${runId}/feedback/${humanId}/screenshot`,
    );
  });

  it('resubmits by editing what was posted instead of duplicating', async () => {
    const res = await api('POST', '/submit', { login: 'yuki', overallComment: 'Updated after fixes' });
    expect(res.statusCode).toBe(201);
    const s = await settled();
    expect(s.submission?.version).toBe(2);
    expect(s.deliveries.every((d) => d.status === 'sent')).toBe(true);
    expect(calls.filter((c) => c.path === 'chat.postMessage')).toHaveLength(0);
    expect(calls.filter((c) => c.path === 'chat.update')).toHaveLength(3);
    expect(
      calls
        .filter((c) => c.api === 'clickup')
        .map((c) => c.path)
        .sort(),
    ).toEqual(['update:cm1', 'update:cm2']);
    expect(calls.filter((c) => c.path === 'comment.create')).toHaveLength(0);
    expect(calls.filter((c) => c.path === 'comment.update')).toHaveLength(1);
    expect(ghComments).toHaveLength(1);
    expect(ghComments[0]!.body).toContain('Updated after fixes');
  });

  it('one failing destination does not block the others, and can be retried', async () => {
    // A new task that ClickUp rejects (non-retryable) next to working destinations.
    await api('PATCH', `/features/${features[1]!.id}`, { login: 'yuki', clickupTaskIds: ['zzz9'] });
    inject = (c) =>
      c.api === 'clickup' && c.path.startsWith('comment:zzz9')
        ? HttpResponse.json({ err: 'Team not authorized' }, { status: 401 })
        : undefined;
    expect((await api('POST', '/submit', { login: 'yuki' })).statusCode).toBe(201);
    const s = await settled();
    const failed = s.deliveries.find((d) => d.status === 'failed')!;
    expect(failed).toMatchObject({
      target: 'clickup',
      targetRef: expect.stringMatching(/^zzz9\|/) as unknown,
      lastError: 'HTTP 401: Team not authorized',
    });
    expect(s.deliveries.filter((d) => d.status === 'sent')).toHaveLength(4);

    inject = () => undefined;
    const r = await api('POST', `/deliveries/${failed.id}/retry`, { login: 'yuki' });
    expect(r.statusCode).toBe(200);
    const after = await settled();
    expect(after.deliveries.find((d) => d.id === failed.id)?.status).toBe('sent');
  });
});

describe('http helper', () => {
  it('parses Retry-After seconds and dates', () => {
    expect(retryAfterMs('3')).toBe(3000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 5_000)).toBe(5000);
    expect(retryAfterMs(null)).toBeNull();
  });
});
