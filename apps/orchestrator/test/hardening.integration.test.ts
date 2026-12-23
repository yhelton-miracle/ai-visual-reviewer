import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  createRun,
  createTestDb,
  getRepo,
  getRun,
  listEvents,
  loadRepoSecrets,
  setRunStatus,
  updateRun,
  upsertRepo,
} from '@air/db';
import { defaultConfig, type ServerMessageBody } from '@air/shared';
import { buildApp, redactUrl } from '../src/app.ts';
import { reapStaleRuns } from '../src/reaper.ts';

const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: '',
  SECRETS_ENCRYPTION_KEY: 'ab'.repeat(32),
};
let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
beforeAll(async () => {
  h = await createTestDb('hardening');
  ({ app } = await buildApp({ env, db: h.db, logger: false, rateLimitMax: 3 }));
});
afterAll(async () => {
  await app?.close();
  await h?.close();
});

describe('§5.25 / §5.26 hardening', () => {
  it('never logs WebSocket tokens', () => {
    expect(redactUrl('/ws/runs/1?token=eyJ.abc.def')).toBe('/ws/runs/1?token=[redacted]');
    expect(redactUrl('/cb?code=xyz&state=1')).toBe('/cb?code=[redacted]&state=1');
    expect(redactUrl('/internal/runs')).toBe('/internal/runs');
  });

  it('serves liveness and readiness probes', async () => {
    expect((await app.inject({ url: '/healthz' })).json()).toMatchObject({ ok: true });
    const ready = await app.inject({ url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({ ok: true, db: true });
  });

  it('rate-limits the public API per IP, but not internal calls or probes', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 5; i++)
      codes.push((await app.inject({ method: 'POST', url: '/api/runs', payload: {} })).statusCode);
    expect(codes.slice(0, 3).every((c) => c !== 429)).toBe(true);
    expect(codes.slice(3)).toEqual([429, 429]);
    for (let i = 0; i < 5; i++) expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
    const internal = await app.inject({
      url: '/internal/runs',
      headers: { authorization: `Bearer ${'i'.repeat(32)}` },
    });
    expect(internal.statusCode).not.toBe(429);
  });

  it('reaps runs whose worker stopped sending heartbeats', async () => {
    const repo = await upsertRepo(h.db, { owner: 'acme', name: 'reap' });
    const mk = async () =>
      createRun(h.db, {
        repoId: repo.id,
        branch: 'b',
        headSha: 'abc',
        trigger: 'api',
        config: defaultConfig(),
        status: 'queued',
      });
    const dead = await mk();
    const alive = await mk();
    const waiting = await mk();
    await setRunStatus(h.db, dead.id, 'running');
    await setRunStatus(h.db, alive.id, 'paused');
    await setRunStatus(h.db, waiting.id, 'awaiting_review');
    await updateRun(h.db, dead.id, { heartbeatAt: new Date(Date.now() - 3 * 60_000) });
    await updateRun(h.db, waiting.id, { heartbeatAt: new Date(Date.now() - 60 * 60_000) });
    const sent: { runId: string; body: ServerMessageBody }[] = [];
    const reaped = await reapStaleRuns({
      db: h.db,
      gh: null,
      broadcast: (runId, body) => sent.push({ runId, body }),
      log: { info: () => {}, warn: () => {} },
    });
    expect(reaped).toEqual([dead.id]);
    const after = await getRun(h.db, dead.id);
    expect(after?.status).toBe('failed');
    expect(after?.error).toMatch(/heartbeat/);
    expect((await getRun(h.db, alive.id))?.status).toBe('paused');
    expect((await getRun(h.db, waiting.id))?.status).toBe('awaiting_review');
    expect(sent).toEqual([{ runId: dead.id, body: { type: 'run.status', status: 'failed' } }]);
    expect((await listEvents(h.db, dead.id)).map((e) => e.type)).toContain('run.reaped');
  });

  it('keeps repo secrets write-only and toggles trust', async () => {
    const repo = await upsertRepo(h.db, { owner: 'acme', name: 'secrets' });
    const auth = { authorization: `Bearer ${'i'.repeat(32)}` };
    const put = await app.inject({
      method: 'PUT',
      url: `/internal/repos/${repo.id}/secrets/TEST_USER_PASSWORD`,
      headers: auth,
      payload: { login: 'yuki', value: 'hunter2-very-secret' },
    });
    expect(put.json()).toEqual({ secrets: ['TEST_USER_PASSWORD'] });
    const bad = await app.inject({
      method: 'PUT',
      url: `/internal/repos/${repo.id}/secrets/lower-case`,
      headers: auth,
      payload: { login: 'yuki', value: 'x' },
    });
    expect(bad.statusCode).toBe(400);
    const view = await app.inject({ url: `/internal/repos/${repo.id}`, headers: auth });
    expect(view.body).not.toContain('hunter2');
    expect(view.json()).toMatchObject({ secrets: ['TEST_USER_PASSWORD'], trusted: false });
    expect((await loadRepoSecrets(h.db, repo.id, 'ab'.repeat(32))).get('TEST_USER_PASSWORD')).toBe(
      'hunter2-very-secret',
    );

    const trust = await app.inject({
      method: 'PATCH',
      url: `/internal/repos/${repo.id}`,
      headers: auth,
      payload: { login: 'yuki', trusted: true },
    });
    expect(trust.json()).toEqual({ trusted: true });
    expect((await getRepo(h.db, repo.id))?.trusted).toBe(true);
    const del = await app.inject({
      method: 'DELETE',
      url: `/internal/repos/${repo.id}/secrets/TEST_USER_PASSWORD`,
      headers: auth,
    });
    expect(del.json()).toEqual({ secrets: [] });
  });
});
