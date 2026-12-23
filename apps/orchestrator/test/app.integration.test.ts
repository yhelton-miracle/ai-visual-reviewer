import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { FastifyInstance } from 'fastify';
import { createRun, createTestDb, listEvents, upsertRepo } from '@air/db';
import { defaultConfig, encodeFrame, envelope } from '@air/shared';
import { signJwt } from '@air/shared/jwt';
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

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
let base: string;
let runId: string;

beforeAll(async () => {
  h = await createTestDb('orch');
  ({ app } = await buildApp({ env, db: h.db, logger: false }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  base = typeof addr === 'object' && addr ? `127.0.0.1:${addr.port}` : '';
  const repo = await upsertRepo(h.db, { owner: 'acme', name: 'shop' });
  runId = (
    await createRun(h.db, {
      repoId: repo.id,
      branch: 'feat/x',
      headSha: 'abc1234',
      trigger: 'manual',
      config: defaultConfig(),
      status: 'running',
    })
  ).id;
});
afterAll(async () => {
  await app?.close();
  await h?.close();
});

const internal = (path: string, init: RequestInit = {}) =>
  fetch(`http://${base}/internal${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.INTERNAL_API_SECRET}`,
      'content-type': 'application/json',
      ...init.headers,
    },
  });

/** A ws client that buffers everything it receives. */
function client(url: string) {
  const ws = new WebSocket(url);
  const json: { type: string; [k: string]: unknown }[] = [];
  const bin: Buffer[] = [];
  let closeCode: number | null = null;
  ws.on('message', (d, isBinary) => (isBinary ? bin.push(d as Buffer) : json.push(JSON.parse(String(d)))));
  ws.on('close', (c) => (closeCode = c));
  const until = async (pred: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error('timeout waiting for condition');
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const opened = new Promise<void>((res, rej) => (ws.once('open', () => res()), ws.once('error', rej)));
  opened.catch(() => undefined);
  const open = () => opened;
  return { ws, json, bin, until, open, closeCode: () => closeCode };
}

async function viewerToken(login: string, role: 'viewer' | 'reviewer') {
  const r = await internal('/viewer-token', { method: 'POST', body: JSON.stringify({ runId, login, role }) });
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}

describe('orchestrator', () => {
  it('protects the internal API', async () => {
    const r = await fetch(`http://${base}/internal/runs`, { headers: { authorization: 'Bearer nope' } });
    expect(r.status).toBe(401);
    const ok = await internal('/runs');
    const list = (await ok.json()) as { id: string; repo: string }[];
    expect(list.find((x) => x.id === runId)?.repo).toBe('acme/shop');
  });

  it('rejects bad viewer and worker tokens', async () => {
    const v = client(`ws://${base}/ws/runs/${runId}?token=garbage`);
    await v.until(() => v.closeCode() !== null);
    expect(v.closeCode()).toBe(4401);
    const other = signJwt(
      { kind: 'worker', runId: '00000000-0000-4000-8000-00000000dead' },
      env.WORKER_SHARED_SECRET,
      60,
    );
    const w = client(`ws://${base}/ws/worker/${runId}?token=${other}`);
    await w.until(() => w.closeCode() !== null);
    expect(w.closeCode()).toBe(4403);
  });

  it('relays state, frames and commands between worker and viewers', async () => {
    const wtoken = signJwt({ kind: 'worker', runId }, env.WORKER_SHARED_SECRET, 60);
    const worker = client(`ws://${base}/ws/worker/${runId}?token=${wtoken}`);
    await worker.open();
    const reviewer = client(
      `ws://${base}/ws/runs/${runId}?token=${await viewerToken('octocat', 'reviewer')}`,
    );
    const watcher = client(`ws://${base}/ws/runs/${runId}?token=${await viewerToken('lurker', 'viewer')}`);
    await reviewer.open();
    await watcher.open();
    await worker.until(() => worker.json.some((m) => m.type === 'viewers.count' && m.count === 2));
    expect(reviewer.json.find((m) => m.type === 'worker.online')).toMatchObject({ online: true });

    worker.ws.send(JSON.stringify(envelope(runId, { type: 'gate.mode', mode: 'paused', speedMs: 0 })));
    worker.ws.send(encodeFrame(1, new Uint8Array([0xff, 0xd8, 0xff])));
    await watcher.until(() => watcher.bin.length === 1 && watcher.json.some((m) => m.type === 'gate.mode'));

    // a read-only viewer cannot control
    watcher.ws.send(JSON.stringify(envelope(runId, { type: 'control', cmd: 'play' })));
    await watcher.until(() => watcher.json.some((m) => m.type === 'error'));
    expect(String(watcher.json.find((m) => m.type === 'error')?.message)).toMatch(/read-only/);

    // a reviewer can, and the worker sees who sent it
    reviewer.ws.send(JSON.stringify(envelope(runId, { type: 'control', cmd: 'play' })));
    await worker.until(() => worker.json.some((m) => (m as { actor?: string }).actor === 'octocat'));
    const relayed = worker.json.find((m) => (m as { actor?: string }).actor) as unknown as {
      actor: string;
      message: { cmd: string };
    };
    expect(relayed.message.cmd).toBe('play');
    await new Promise((r) => setTimeout(r, 100));
    const events = await listEvents(h.db, runId);
    expect(events.some((e) => e.type === 'control.play' && e.actor === 'octocat')).toBe(true);

    worker.ws.close();
    await reviewer.until(
      () => reviewer.json.filter((m) => m.type === 'worker.online').at(-1)?.online === false,
    );
    reviewer.ws.close();
    watcher.ws.close();
  });
});
