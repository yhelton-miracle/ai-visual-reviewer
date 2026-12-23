import { generateKeyPairSync, createHmac } from 'node:crypto';
import {
  COMMENT_MARKER,
  escapeMd,
  openSpecsPullRequest,
  renderRunSummary,
  upsertMarkerComment,
} from '../src/index.ts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  checkStateFor,
  createCheckRun,
  GithubApp,
  normalizePrivateKey,
  readRepoFile,
  updateCheckRun,
} from '../src/index.ts';

const API = 'https://gh.test';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const calls: { method: string; path: string; body: unknown }[] = [];
const comments: { id: number; body: string; html_url: string }[] = [{ id: 1, body: 'lgtm', html_url: 'x' }];
const server = setupServer(
  http.post(`${API}/app/installations/:id/access_tokens`, () =>
    HttpResponse.json({ token: 'ghs_test', expires_at: new Date(Date.now() + 3600e3).toISOString() }),
  ),
  http.post(`${API}/repos/:o/:r/check-runs`, async ({ request }) => {
    calls.push({ method: 'POST', path: new URL(request.url).pathname, body: await request.json() });
    return HttpResponse.json({ id: 77 });
  }),
  http.patch(`${API}/repos/:o/:r/check-runs/:id`, async ({ request }) => {
    calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body: await request.json() });
    return HttpResponse.json({ id: 77 });
  }),
  http.get(`${API}/repos/:o/:r/issues/:n/comments`, () => HttpResponse.json(comments)),
  http.post(`${API}/repos/:o/:r/issues/:n/comments`, async ({ request }) => {
    const body = ((await request.json()) as { body: string }).body;
    comments.push({ id: 5, body, html_url: 'https://gh/c/5' });
    calls.push({ method: 'POST', path: 'comment', body });
    return HttpResponse.json({ id: 5, html_url: 'https://gh/c/5' });
  }),
  http.patch(`${API}/repos/:o/:r/issues/comments/:id`, async ({ request }) => {
    calls.push({ method: 'PATCH', path: 'comment', body: await request.json() });
    return HttpResponse.json({ id: 5, html_url: 'https://gh/c/5' });
  }),
  http.get(`${API}/repos/:o/:r/contents/:path`, ({ params }) =>
    params.path === '.ai-review.yml'
      ? HttpResponse.json({
          type: 'file',
          encoding: 'base64',
          content: Buffer.from('version: 1\n').toString('base64'),
        })
      : HttpResponse.json({ message: 'Not Found' }, { status: 404 }),
  ),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => (calls.length = 0));
afterAll(() => server.close());

const gh = new GithubApp({
  appId: '1',
  privateKey: privateKey.replace(/\n/g, '\\n'),
  webhookSecret: 's3cret',
  apiBase: API,
});

describe('GithubApp', () => {
  it('normalizes escaped PEM keys', () => {
    expect(normalizePrivateKey('a\\nb')).toBe('a\nb');
  });

  it('verifies webhook signatures', async () => {
    const body = JSON.stringify({ zen: 'hi' });
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(await gh.verify(body, sig)).toBe(true);
    expect(await gh.verify(body, 'sha256=deadbeef')).toBe(false);
    expect(await gh.verify(body, undefined)).toBe(false);
  });

  it('mints installation tokens and manages check runs', async () => {
    expect(await gh.installationToken(5)).toBe('ghs_test');
    const octo = await gh.installation(5);
    const id = await createCheckRun(octo, {
      owner: 'acme',
      repo: 'shop',
      headSha: 'abc',
      detailsUrl: 'https://d/runs/1',
      runId: 'r1',
      status: 'pending_preview',
    });
    expect(id).toBe(77);
    expect(calls[0]?.body).toMatchObject({
      name: 'AI visual review',
      head_sha: 'abc',
      status: 'queued',
      external_id: 'r1',
    });
    await updateCheckRun(octo, {
      owner: 'acme',
      repo: 'shop',
      checkRunId: 77,
      status: 'awaiting_review',
      summary: 'done',
    });
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      body: { status: 'completed', conclusion: 'neutral' },
    });
  });

  it('reads config files and returns null for missing ones', async () => {
    const octo = await gh.installation(5);
    expect(await readRepoFile(octo, 'acme', 'shop', '.ai-review.yml', 'abc')).toBe('version: 1\n');
    expect(await readRepoFile(octo, 'acme', 'shop', 'missing.yml', 'abc')).toBeNull();
  });

  it('maps every run status to a check state', () => {
    expect(checkStateFor('failed')).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(checkStateFor('running').status).toBe('in_progress');
  });
});

describe('PR summary', () => {
  it('escapes user text and never pings', () => {
    expect(escapeMd('a|b <script> @alice\nnext')).toBe('a\\|b \\<script\\> @\u200balice next');
  });

  it('renders a table with evidence links', () => {
    const md = renderRunSummary({
      heading: 'AI review',
      reportUrl: 'https://d/runs/1/report',
      scenarios: [{ id: 's1', featureTitle: 'Notes', title: 'Create | save', ai: 'fail', human: null }],
    });
    expect(md).toContain(
      '| Notes | Create \\| save | ❌ fail | ⏳ | [evidence](https://d/runs/1/report#scenario-s1) |',
    );
  });

  it('creates the marker comment once, then edits it', async () => {
    const octo = await gh.installation(5);
    const first = await upsertMarkerComment(octo, {
      owner: 'acme',
      repo: 'shop',
      issueNumber: 7,
      body: 'v1',
    });
    expect(first.created).toBe(true);
    const second = await upsertMarkerComment(octo, {
      owner: 'acme',
      repo: 'shop',
      issueNumber: 7,
      body: 'v2',
    });
    expect(second.created).toBe(false);
    expect(calls.filter((c) => c.path === 'comment').map((c) => c.method)).toEqual(['POST', 'PATCH']);
    expect(String(calls[0]?.body)).toContain(COMMENT_MARKER);
  });
});

describe('spec PRs (Phase 7)', () => {
  it('commits only spec files on a fresh branch and opens a PR, then moves the branch on regeneration', async () => {
    const seen: { method: string; path: string; body: unknown }[] = [];
    let refExists = false;
    let prOpen = false;
    const rec = async (request: Request) =>
      seen.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json() });
    server.use(
      http.get(`${API}/repos/:o/:r/git/commits/:sha`, () =>
        HttpResponse.json({ sha: 'head', tree: { sha: 'tree0' } }),
      ),
      http.post(`${API}/repos/:o/:r/git/trees`, async ({ request }) => {
        await rec(request);
        return HttpResponse.json({ sha: 'tree1' });
      }),
      http.post(`${API}/repos/:o/:r/git/commits`, async ({ request }) => {
        await rec(request);
        return HttpResponse.json({ sha: 'c1' });
      }),
      http.post(`${API}/repos/:o/:r/git/refs`, async ({ request }) => {
        await rec(request);
        if (refExists) return HttpResponse.json({ message: 'Reference already exists' }, { status: 422 });
        refExists = true;
        return HttpResponse.json({ ref: 'x' });
      }),
      http.patch(`${API}/repos/:o/:r/git/refs/*`, async ({ request }) => {
        await rec(request);
        return HttpResponse.json({ ref: 'x' });
      }),
      http.get(`${API}/repos/:o/:r/pulls`, () =>
        HttpResponse.json(
          prOpen
            ? [
                {
                  number: 9,
                  title: 't',
                  body: '',
                  base: { ref: 'feat', sha: 'b' },
                  html_url: 'https://gh/pr/9',
                },
              ]
            : [],
        ),
      ),
      http.post(`${API}/repos/:o/:r/pulls`, async ({ request }) => {
        await rec(request);
        prOpen = true;
        return HttpResponse.json({ number: 9, html_url: 'https://gh/pr/9' });
      }),
      http.patch(`${API}/repos/:o/:r/pulls/:n`, async ({ request }) => {
        await rec(request);
        return HttpResponse.json({ number: 9, html_url: 'https://gh/pr/9' });
      }),
    );
    const octo = await gh.installation(5);
    const input = {
      owner: 'o',
      repo: 'r',
      baseBranch: 'feat',
      headSha: 'head',
      branch: 'ai-review/specs-abc1234',
      files: [{ path: 'e2e/ai-generated/a.spec.ts', content: 'test()' }],
      title: 'specs',
      body: 'b',
    };
    expect((await openSpecsPullRequest(octo, input)).url).toBe('https://gh/pr/9');
    const tree = seen.find((c) => c.path.endsWith('/git/trees'))!.body as {
      base_tree: string;
      tree: { path: string }[];
    };
    expect(tree.base_tree).toBe('tree0');
    expect(tree.tree.map((t) => t.path)).toEqual(['e2e/ai-generated/a.spec.ts']);
    expect(
      (seen.find((c) => c.path.endsWith('/git/commits'))!.body as { parents: string[] }).parents,
    ).toEqual(['head']);
    expect(seen.find((c) => c.path.endsWith('/pulls'))!.body).toMatchObject({
      head: input.branch,
      base: 'feat',
    });

    seen.length = 0;
    await openSpecsPullRequest(octo, input);
    expect(seen.map((c) => `${c.method} ${decodeURIComponent(c.path).replace('/repos/o/r', '')}`)).toEqual([
      'POST /git/trees',
      'POST /git/commits',
      'POST /git/refs',
      'PATCH /git/refs/heads/ai-review/specs-abc1234',
      'PATCH /pulls/9',
    ]);
    expect((seen[3]!.body as { force: boolean }).force).toBe(true);
  });
});
