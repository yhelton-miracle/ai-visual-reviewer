import { describe, expect, it } from 'vitest';
import { encodeFrame, envelope } from '@air/shared';
import { Hub, type HubSocket } from '../src/hub.ts';

class Fake implements HubSocket {
  sent: (string | Uint8Array)[] = [];
  bufferedAmount = 0;
  readyState = 1;
  closed: [number?, string?] | null = null;
  send(d: string | Uint8Array) {
    this.sent.push(d);
  }
  close(code?: number, reason?: string) {
    this.closed = [code, reason];
    this.readyState = 3;
  }
  json() {
    return this.sent
      .filter((d): d is string => typeof d === 'string')
      .map((d) => JSON.parse(d) as { type: string; [k: string]: unknown });
  }
  binary() {
    return this.sent.filter((d) => typeof d !== 'string');
  }
}

const RUN = '00000000-0000-4000-8000-000000000001';

describe('Hub', () => {
  it('drops frames (not JSON) for a viewer whose socket is backed up', () => {
    const hub = new Hub({ maxBufferedBytes: 1000 });
    const worker = new Fake();
    const w = hub.attachWorker(RUN, worker);
    const fast = new Fake();
    const slow = new Fake();
    hub.attachViewer(RUN, { socket: fast, login: 'a', role: 'viewer' });
    hub.attachViewer(RUN, { socket: slow, login: 'b', role: 'viewer' });
    slow.bufferedAmount = 5000;
    w.message(encodeFrame(1, new Uint8Array([0xff, 0xd8])), true);
    w.message(JSON.stringify(envelope(RUN, { type: 'run.cost', costUsd: 0.1 })), false);
    expect(fast.binary()).toHaveLength(1);
    expect(slow.binary()).toHaveLength(0);
    expect(slow.json().some((m) => m.type === 'run.cost')).toBe(true);
  });

  it('sends the cached snapshot + last frame to late joiners and keeps it current', () => {
    const hub = new Hub();
    const worker = new Fake();
    const w = hub.attachWorker(RUN, worker);
    const snapshot = {
      status: 'running',
      mode: 'paused',
      speedMs: 0,
      scenarios: [],
      features: [],
      currentScenarioId: null,
      currentFeatureId: null,
      pendingAction: null,
      question: null,
      briefing: null,
      featureResults: null,
      logs: [],
      frameMeta: null,
      viewers: 0,
      costUsd: 0,
    };
    w.message(JSON.stringify(envelope(RUN, { type: 'run.snapshot', snapshot })), false);
    w.message(JSON.stringify(envelope(RUN, { type: 'gate.mode', mode: 'playing', speedMs: 300 })), false);
    w.message(encodeFrame(7, new Uint8Array([1, 2, 3])), true);
    const late = new Fake();
    hub.attachViewer(RUN, { socket: late, login: 'z', role: 'viewer' });
    const snap = late.json().find((m) => m.type === 'run.snapshot') as unknown as {
      snapshot: { mode: string; speedMs: number; viewers: number };
    };
    expect(snap.snapshot).toMatchObject({ mode: 'playing', speedMs: 300, viewers: 1 });
    expect(late.binary()).toHaveLength(1);
    // the worker was asked for a fresh snapshot and told the viewer count
    const types = worker.json().map((m) => m.type);
    expect(types).toContain('worker.request_snapshot');
    expect(
      worker
        .json()
        .filter((m) => m.type === 'viewers.count')
        .at(-1),
    ).toMatchObject({ count: 1 });
  });

  it('drops invalid worker messages and messages for other runs', () => {
    const hub = new Hub();
    const w = hub.attachWorker(RUN, new Fake());
    const v = new Fake();
    hub.attachViewer(RUN, { socket: v, login: 'a', role: 'viewer' });
    v.sent = [];
    w.message('{"type":"nope"}', false);
    w.message(JSON.stringify(envelope('other', { type: 'run.cost', costUsd: 1 })), false);
    expect(v.sent).toHaveLength(0);
  });

  it('tells viewers when the worker goes away and replaces a duplicate worker', () => {
    const hub = new Hub();
    const w1 = new Fake();
    hub.attachWorker(RUN, w1);
    const v = new Fake();
    hub.attachViewer(RUN, { socket: v, login: 'a', role: 'reviewer' });
    const w2 = new Fake();
    const h2 = hub.attachWorker(RUN, w2);
    expect(w1.closed?.[0]).toBe(4009);
    h2.close();
    expect(
      v
        .json()
        .filter((m) => m.type === 'worker.online')
        .at(-1),
    ).toMatchObject({ online: false });
  });

  it('redacts typed characters before audit-logging takeover keys', () => {
    const logged: unknown[] = [];
    const hub = new Hub({ onCommand: (_r, _a, m) => logged.push(m) });
    hub.attachWorker(RUN, new Fake());
    const v = new Fake();
    const h = hub.attachViewer(RUN, { socket: v, login: 'a', role: 'reviewer' });
    h.message(
      JSON.stringify(
        envelope(RUN, { type: 'input.key', kind: 'down', key: 'p', code: 'KeyP', text: 'p', modifiers: 0 }),
      ),
      false,
    );
    expect(JSON.stringify(logged)).not.toContain('KeyP');
    expect(logged[0]).toMatchObject({ key: '•', text: '•' });
  });
});
