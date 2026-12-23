import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { detectPreviewUrl, openGitAccess, parseRepoRef, reportStatus, tokenOctokit } from '../src/index.ts';

const API = 'http://gh.test';
const statuses: unknown[] = [];
const server = setupServer(
  http.get(`${API}/repos/o/r/deployments`, ({ request }) =>
    HttpResponse.json(
      new URL(request.url).searchParams.get('sha') === 'abc'
        ? [
            { id: 1, environment: 'Production' },
            { id: 2, environment: 'Preview' },
          ]
        : [],
    ),
  ),
  http.get(`${API}/repos/o/r/deployments/:id/statuses`, ({ params }) =>
    HttpResponse.json(
      params.id === '2'
        ? [{ state: 'success', environment_url: 'https://pr-1.preview.test' }]
        : [{ state: 'success', environment_url: 'https://prod.test' }],
    ),
  ),
  http.get(`${API}/repos/o/r/commits/:ref/status`, () =>
    HttpResponse.json({
      statuses: [{ state: 'success', context: 'Vercel', target_url: 'https://vercel-preview.test' }],
    }),
  ),
  http.post(`${API}/repos/o/r/statuses/:sha`, async ({ request, params }) => {
    statuses.push({ sha: params.sha, ...((await request.json()) as object) });
    return HttpResponse.json({ id: 1 });
  }),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

describe('Phase 9.3 git provider', () => {
  it('parses repo references', () => {
    expect(parseRepoRef('acme/shop')).toEqual({ owner: 'acme', name: 'shop', pr: null });
    expect(parseRepoRef('https://github.com/acme/shop.git')).toEqual({
      owner: 'acme',
      name: 'shop',
      pr: null,
    });
    expect(parseRepoRef('https://github.com/acme/shop/pull/42')).toEqual({
      owner: 'acme',
      name: 'shop',
      pr: 42,
    });
    expect(parseRepoRef('git@github.com:acme/my.repo.git')).toEqual({
      owner: 'acme',
      name: 'my.repo',
      pr: null,
    });
    expect(parseRepoRef('not a repo')).toBeNull();
    expect(parseRepoRef('a/b/c/d')).toBeNull();
  });

  it('detects preview URLs from deployments (matching the environment), then commit statuses', async () => {
    const octo = tokenOctokit('t', API);
    expect(await detectPreviewUrl(octo, 'o', 'r', 'abc', (e) => /preview/i.test(e))).toEqual({
      url: 'https://pr-1.preview.test',
      source: 'deployment:Preview',
    });
    expect(await detectPreviewUrl(octo, 'o', 'r', 'zzz')).toEqual({
      url: 'https://vercel-preview.test',
      source: 'status:Vercel',
    });
  });

  it('uses a token when the App is not installed and reports commit statuses', async () => {
    const access = await openGitAccess(null, { installationId: null }, async () => 'ghp_x', API);
    expect(access?.via).toBe('token');
    expect(await openGitAccess(null, { installationId: null }, async () => null)).toBeNull();
    const id = await reportStatus(access!, {
      owner: 'o',
      repo: 'r',
      sha: 'abc',
      runId: 'run-1',
      checkRunId: null,
      status: 'running',
      detailsUrl: 'http://dash.test/runs/run-1',
    });
    expect(id).toBeNull();
    await reportStatus(access!, {
      owner: 'o',
      repo: 'r',
      sha: 'abc',
      runId: 'run-1',
      checkRunId: null,
      status: 'awaiting_review',
      detailsUrl: 'x',
      conclusion: 'failure',
      title: 'Changes requested',
    });
    expect(statuses).toEqual([
      expect.objectContaining({
        sha: 'abc',
        state: 'pending',
        context: 'AI visual review',
        target_url: 'http://dash.test/runs/run-1',
      }),
      expect.objectContaining({ state: 'failure', description: 'Changes requested' }),
    ]);
  });
});
