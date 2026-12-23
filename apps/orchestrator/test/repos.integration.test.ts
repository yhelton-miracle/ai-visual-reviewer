import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FastifyInstance } from 'fastify';
import { createTestDb, getRun, upsertConnection, upsertRepo } from '@air/db';
import { buildApp } from '../src/app.ts';

const KEY = 'cd'.repeat(32);
const GH = 'http://gh.test';
const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: 'prod.example.com',
  SECRETS_ENCRYPTION_KEY: KEY,
  GITHUB_API_BASE: GH,
};
const statuses: { sha: string; state: string }[] = [];
const repoJson = (name: string, push: boolean) => ({
  name,
  full_name: `acme/${name}`,
  owner: { login: 'acme' },
  default_branch: 'main',
  private: true,
  html_url: `https://github.com/acme/${name}`,
  description: null,
  permissions: { admin: false, push, pull: true },
});
const server = setupServer(
  http.get(`${GH}/repos/acme/:name`, ({ params }) =>
    params.name === 'missing'
      ? HttpResponse.json({ message: 'Not Found' }, { status: 404 })
      : HttpResponse.json(repoJson(String(params.name), params.name !== 'readonly')),
  ),
  http.get(`${GH}/user/repos`, () =>
    HttpResponse.json([
      { ...repoJson('shop', true), pushed_at: '2026-12-01T00:00:00Z' },
      { ...repoJson('readonly', false), pushed_at: null },
    ]),
  ),
  http.get(`${GH}/repos/acme/shop/pulls`, () =>
    HttpResponse.json([
      {
        number: 7,
        title: 'Cart badge',
        user: { login: 'dev', avatar_url: 'a' },
        head: { ref: 'feat/cart', sha: 'abc7' },
        base: { ref: 'main' },
        draft: false,
        updated_at: '2026-12-01T00:00:00Z',
        html_url: 'u',
      },
    ]),
  ),
  http.get(`${GH}/repos/acme/shop/pulls/7`, () =>
    HttpResponse.json({
      number: 7,
      title: 'Cart badge',
      state: 'open',
      merged_at: null,
      body: 'Fixes CU-123',
      user: { login: 'dev', avatar_url: 'a' },
      head: { ref: 'feat/cart', sha: 'abc7' },
      base: { ref: 'main', sha: 'base1' },
      draft: false,
      updated_at: 'x',
      html_url: 'u',
    }),
  ),
  http.get(`${GH}/repos/acme/shop/branches`, () =>
    HttpResponse.json([{ name: 'main' }, { name: 'feat/cart' }]),
  ),
  http.get(`${GH}/repos/acme/shop/branches/:b`, ({ params }) =>
    params.b === 'nope'
      ? HttpResponse.json({ message: 'Branch not found' }, { status: 404 })
      : HttpResponse.json({ commit: { sha: 'def9' } }),
  ),
  http.get(`${GH}/repos/acme/shop/contents/.ai-review.yml`, () =>
    HttpResponse.json({ message: 'Not Found' }, { status: 404 }),
  ),
  http.get(`${GH}/repos/acme/shop/deployments`, ({ request }) =>
    HttpResponse.json(
      new URL(request.url).searchParams.get('sha') === 'abc7' ? [{ id: 5, environment: 'Preview' }] : [],
    ),
  ),
  http.get(`${GH}/repos/acme/shop/deployments/5/statuses`, () =>
    HttpResponse.json([{ state: 'success', environment_url: 'https://pr-7.preview.test' }]),
  ),
  http.get(`${GH}/repos/acme/shop/commits/:ref/status`, () => HttpResponse.json({ statuses: [] })),
  http.post(`${GH}/repos/acme/shop/statuses/:sha`, async ({ params, request }) => {
    statuses.push({ sha: String(params.sha), state: ((await request.json()) as { state: string }).state });
    return HttpResponse.json({});
  }),
);

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
const auth = { authorization: `Bearer ${env.INTERNAL_API_SECRET}` };
const as = (id: string) => ({ ...auth, 'x-user-id': id });
let owner = '';
let ws = '';
let other = '';
let repoId = '';

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  h = await createTestDb('repos');
  ({ app } = await buildApp({ env, db: h.db, logger: false }));
  const signIn = async (login: string) =>
    (
      await app.inject({
        method: 'POST',
        url: '/internal/users/upsert',
        headers: auth,
        payload: { provider: 'github', providerAccountId: login, login },
      })
    ).json() as {
      user: { id: string };
      workspaces: { id: string }[];
    };
  const o = await signIn('owner');
  owner = o.user.id;
  ws = o.workspaces[0]!.id;
  const x = await signIn('stranger');
  other = x.workspaces[0]!.id;
  await upsertConnection(h.db, KEY, { workspaceId: ws, kind: 'github', secret: 'github_pat_owner_token' });
  await upsertConnection(h.db, KEY, {
    workspaceId: other,
    kind: 'github',
    secret: 'github_pat_stranger_token',
  });
  (globalThis as { stranger?: string }).stranger = x.user.id;
});
afterAll(async () => {
  server.close();
  await app?.close();
  await h?.close();
});

describe('Phase 9.3 repositories', () => {
  it('lists pushable candidates from the GitHub connection', async () => {
    const r = await app.inject({ url: `/internal/workspaces/${ws}/git/candidates`, headers: as(owner) });
    expect(r.json()).toMatchObject({
      source: 'connection',
      repos: [{ fullName: 'acme/shop', private: true }],
    });
  });

  it('adds a repo only with push access, and never steals one from another workspace', async () => {
    const ro = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/repos`,
      headers: as(owner),
      payload: { owner: 'acme', name: 'readonly' },
    });
    expect(ro.statusCode).toBe(403);
    const missing = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/repos`,
      headers: as(owner),
      payload: { owner: 'acme', name: 'missing' },
    });
    expect(missing.statusCode).toBe(404);
    const ok = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/repos`,
      headers: as(owner),
      payload: { owner: 'acme', name: 'shop' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      created: true,
      repo: { fullName: 'acme/shop', defaultBranch: 'main', private: true, access: 'token' },
    });
    repoId = ok.json().repo.id;
    const stranger = (globalThis as { stranger?: string }).stranger!;
    const steal = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${other}/repos`,
      headers: as(stranger),
      payload: { owner: 'acme', name: 'shop' },
    });
    expect(steal.statusCode).toBe(409);
    // a legacy repo (from an App install before workspaces) can be claimed
    await upsertRepo(h.db, { owner: 'acme', name: 'legacy' });
    const claim = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/repos`,
      headers: as(owner),
      payload: { owner: 'acme', name: 'legacy' },
    });
    expect(claim.json()).toMatchObject({ created: true, repo: { fullName: 'acme/legacy' } });
  });

  it('lists open pull requests and branches', async () => {
    const r = await app.inject({
      url: `/internal/workspaces/${ws}/repos/${repoId}/pulls`,
      headers: as(owner),
    });
    expect(r.json()).toMatchObject({
      connected: true,
      pulls: [{ number: 7, title: 'Cart badge', headSha: 'abc7', lastRun: null }],
      branches: ['main', 'feat/cart'],
    });
    const stranger = (globalThis as { stranger?: string }).stranger!;
    expect(
      (await app.inject({ url: `/internal/workspaces/${ws}/repos/${repoId}/pulls`, headers: as(stranger) }))
        .statusCode,
    ).toBe(404);
  });
});

describe('Phase 9.4 self-serve runs', () => {
  it('preflights a PR: head, detected preview, AI readiness', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/internal/runs/preflight',
      headers: as(owner),
      payload: { repoId, prNumber: 7 },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      branch: 'feat/cart',
      headSha: 'abc7',
      title: 'Cart badge',
      previewUrl: 'https://pr-7.preview.test',
      previewSource: 'deployment:Preview',
      ai: { ready: false },
      access: 'token',
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/internal/runs/preflight',
          headers: as(owner),
          payload: { repoId, branch: 'nope' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/internal/runs/preflight',
          headers: as(owner),
          payload: { repoId },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('refuses to start without an AI provider, a preview, or with a denied URL', async () => {
    const noAi = await app.inject({
      method: 'POST',
      url: '/internal/runs',
      headers: as(owner),
      payload: { repoId, prNumber: 7 },
    });
    expect(noAi.json()).toMatchObject({ code: 'no_ai' });
    await upsertConnection(h.db, KEY, {
      workspaceId: ws,
      kind: 'anthropic',
      secret: 'sk-ant-api03-xxxxxxxx',
    });
    const noPreview = await app.inject({
      method: 'POST',
      url: '/internal/runs',
      headers: as(owner),
      payload: { repoId, branch: 'main' },
    });
    expect(noPreview.json()).toMatchObject({ code: 'no_preview' });
    const denied = await app.inject({
      method: 'POST',
      url: '/internal/runs',
      headers: as(owner),
      payload: { repoId, branch: 'main', previewUrl: 'https://prod.example.com' },
    });
    expect(denied.json()).toMatchObject({ code: 'denied' });
  });

  it('starts a run for a PR, attributed to the user, with a pending commit status', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/internal/runs',
      headers: as(owner),
      payload: { repoId, prNumber: 7 },
    });
    expect(r.statusCode).toBe(201);
    const run = await getRun(h.db, r.json().runId);
    expect(run).toMatchObject({
      trigger: 'manual',
      createdBy: owner,
      prNumber: 7,
      headSha: 'abc7',
      previewUrl: 'https://pr-7.preview.test',
    });
    expect(run!.meta.clickupTaskIds).toContain('CU-123');
    expect(statuses).toContainEqual({ sha: 'abc7', state: 'pending' });
    const mine = await app.inject({ url: '/internal/runs/page?mine=1', headers: as(owner) });
    expect(mine.json().items.map((i: { id: string }) => i.id)).toContain(run!.id);
  });

  it('Phase 9.6: refuses private preview URLs and enforces the active-run quota', async () => {
    const strict = await buildApp({
      env: { ...env, ALLOW_PRIVATE_PREVIEW_URLS: false, MAX_ACTIVE_RUNS_PER_WORKSPACE: 1 },
      db: h.db,
      logger: false,
    });
    try {
      for (const previewUrl of [
        'http://127.0.0.1:5174',
        'http://169.254.169.254/latest',
        'http://localhost:3000',
      ]) {
        const r = await strict.app.inject({
          method: 'POST',
          url: '/internal/runs',
          headers: as(owner),
          payload: { repoId, branch: 'feat/cart', previewUrl },
        });
        expect(r.statusCode).toBe(422);
        expect(r.json()).toMatchObject({ code: 'unsafe_url' });
      }
      // The PR run from the previous test is still active: the workspace is at its limit of 1.
      const over = await strict.app.inject({
        method: 'POST',
        url: '/internal/runs',
        headers: as(owner),
        payload: { repoId, branch: 'feat/cart', previewUrl: 'https://8.8.8.8' },
      });
      expect(over.statusCode).toBe(429);
      expect(over.json()).toMatchObject({ code: 'quota' });
    } finally {
      await strict.app.close();
    }
  });

  it('Phase 9.8: a run with “Report to GitHub” off writes nothing to GitHub', async () => {
    const before = statuses.length;
    const pf = await app.inject({
      method: 'POST',
      url: '/internal/runs/preflight',
      headers: as(owner),
      payload: { repoId, prNumber: 7 },
    });
    expect(pf.json().prState).toBe('open');
    const r = await app.inject({
      method: 'POST',
      url: '/internal/runs',
      headers: as(owner),
      payload: { repoId, branch: 'main', previewUrl: 'https://main.preview.test', report: false },
    });
    expect(r.statusCode).toBe(201);
    const run = await getRun(h.db, r.json().runId);
    expect(run!.meta.quiet).toBe(true);
    expect(statuses.length).toBe(before); // no commit status posted
    // The final review offers no GitHub destination for a quiet run.
    const dest = await app.inject({
      method: 'GET',
      url: `/internal/runs/${r.json().runId}/review/destinations`,
      headers: as(owner),
    });
    expect(dest.statusCode).toBe(200);
    expect(dest.json().github).toMatchObject({ available: false, enabled: false });
    expect(dest.json().github.warnings[0]).toMatch(/Report to GitHub/);
  });
});
