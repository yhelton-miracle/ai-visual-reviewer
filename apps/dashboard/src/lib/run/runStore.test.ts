import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeFrame, envelope, type RunSnapshot } from '@air/shared';
import { createRunStore } from './runStore.svelte.ts';

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  binaryType = '';
  sent: string[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(url: URL) {
    this.url = String(url);
    FakeSocket.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(body: object) {
    this.onmessage?.({ data: JSON.stringify(envelope(RUN, body)) });
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const RUN = '00000000-0000-4000-8000-000000000001';
const snapshot: RunSnapshot = {
  status: 'running',
  mode: 'paused',
  speedMs: 300,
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
  viewers: 2,
  costUsd: 0.01,
};

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const token = async () => ({ token: 't', role: 'reviewer' as const, wsUrl: 'ws://hub' });

describe('createRunStore', () => {
  it('connects with the token, applies snapshots and incremental messages', async () => {
    const store = createRunStore(RUN, token);
    store.start();
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
    const ws = FakeSocket.all[0]!;
    expect(ws.url).toBe(`ws://hub/ws/runs/${RUN}?token=t`);
    ws.open();
    ws.receive({ type: 'worker.online', online: true });
    ws.receive({ type: 'run.snapshot', snapshot });
    expect(store.state).toMatchObject({
      connection: 'open',
      mode: 'paused',
      speedMs: 300,
      viewers: 2,
      role: 'reviewer',
    });
    expect(store.canControl).toBe(true);

    ws.receive({ type: 'gate.mode', mode: 'playing', speedMs: 0 });
    ws.receive({ type: 'agent.text', scenarioId: 's', text: '✅ check text_visible: ok' });
    ws.receive({ type: 'nonsense' }); // ignored
    expect(store.state.mode).toBe('playing');
    expect(store.state.agent[0]?.kind).toBe('check-pass');

    expect(store.control('pause')).toBe(true);
    expect(JSON.parse(ws.sent[0]!)).toMatchObject({ type: 'control', cmd: 'pause', runId: RUN, v: 1 });
    store.stop();
  });

  it('delivers binary frames to listeners, not to state', async () => {
    const store = createRunStore(RUN, token);
    store.start();
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
    const ws = FakeSocket.all[0]!;
    ws.open();
    const got: number[] = [];
    store.onFrame((_jpeg, seq) => got.push(seq));
    const f = encodeFrame(42, new Uint8Array([0xff, 0xd8]));
    ws.onmessage?.({ data: f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) });
    expect(got).toEqual([42]);
    expect(store.state.hasFrame).toBe(true);
    store.stop();
  });

  it('reconnects with backoff and a fresh token after the socket drops', async () => {
    const fetchToken = vi.fn(token);
    const store = createRunStore(RUN, fetchToken);
    store.start();
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.close(1006);
    expect(store.state.connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(2));
    expect(fetchToken).toHaveBeenCalledTimes(2);
    FakeSocket.all[1]!.open();
    expect(store.state.connection).toBe('open');
    store.stop();
  });
});
