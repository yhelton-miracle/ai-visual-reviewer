import { generateKeyPairSync, createHmac } from 'node:crypto';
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
      body: { status: 'completed', conclusion: 'action_required' },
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
