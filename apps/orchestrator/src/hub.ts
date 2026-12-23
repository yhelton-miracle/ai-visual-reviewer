import {
  ClientMessage,
  envelope,
  type RunSnapshot,
  ServerMessage,
  type ServerMessageBody,
  type ViewerRole,
} from '@air/shared';

/** The subset of a `ws` WebSocket the hub needs (lets tests use fakes). */
export interface HubSocket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  readonly readyState: number;
}

export interface Viewer {
  socket: HubSocket;
  login: string;
  role: ViewerRole;
}

interface Room {
  worker: HubSocket | null;
  viewers: Set<Viewer>;
  lastSnapshot: RunSnapshot | null;
  lastFrame: Uint8Array | null;
}

export interface HubOptions {
  /** Persist a viewer command (audit log). Noisy input events are filtered before this is called. */
  onCommand?: (runId: string, actor: string, msg: ClientMessage) => void;
  /** Max bytes queued on a viewer socket before binary frames are dropped for it. */
  maxBufferedBytes?: number;
  log?: { warn(obj: object, msg?: string): void; info(obj: object, msg?: string): void };
}

const OPEN = 1;
const REVIEWER_ONLY = new Set<ClientMessage['type']>([
  'control',
  'decision',
  'instruct',
  'answer',
  'input.mouse',
  'input.wheel',
  'input.key',
]);

/** Relays a run's live state between its worker and any number of viewers (§5.9). */
export class Hub {
  private rooms = new Map<string, Room>();
  private opts: Required<Pick<HubOptions, 'maxBufferedBytes'>> & HubOptions;

  constructor(opts: HubOptions = {}) {
    this.opts = { maxBufferedBytes: 2 * 1024 * 1024, ...opts };
  }

  private room(runId: string): Room {
    let r = this.rooms.get(runId);
    if (!r) {
      r = { worker: null, viewers: new Set(), lastSnapshot: null, lastFrame: null };
      this.rooms.set(runId, r);
    }
    return r;
  }

  private gc(runId: string) {
    const r = this.rooms.get(runId);
    if (r && !r.worker && !r.viewers.size) this.rooms.delete(runId);
  }

  stats(runId: string) {
    const r = this.rooms.get(runId);
    return { worker: !!r?.worker, viewers: r?.viewers.size ?? 0, hasSnapshot: !!r?.lastSnapshot };
  }

  snapshot(runId: string): RunSnapshot | null {
    return this.rooms.get(runId)?.lastSnapshot ?? null;
  }

  // ── worker side ──────────────────────────────────────────────────────────
  attachWorker(runId: string, socket: HubSocket) {
    const r = this.room(runId);
    if (r.worker && r.worker !== socket) r.worker.close(4009, 'replaced by a new worker connection');
    r.worker = socket;
    this.toViewers(runId, { type: 'worker.online', online: true });
    this.sendViewerCount(runId);
    return {
      message: (data: string | Uint8Array, isBinary: boolean) =>
        this.fromWorker(runId, socket, data, isBinary),
      close: () => {
        if (r.worker !== socket) return;
        r.worker = null;
        this.toViewers(runId, { type: 'worker.online', online: false });
        this.gc(runId);
      },
    };
  }

  private fromWorker(runId: string, socket: HubSocket, data: string | Uint8Array, isBinary: boolean) {
    const r = this.rooms.get(runId);
    if (!r || r.worker !== socket) return;
    if (isBinary) {
      const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      r.lastFrame = buf;
      for (const v of r.viewers) {
        if (v.socket.readyState !== OPEN) continue;
        if (v.socket.bufferedAmount > this.opts.maxBufferedBytes) continue; // backpressure: drop frames only
        v.socket.send(buf);
      }
      return;
    }
    let parsed: ServerMessage;
    try {
      const raw = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)) as unknown;
      const res = ServerMessage.safeParse(raw);
      if (!res.success) {
        this.opts.log?.warn(
          { runId, issues: res.error.issues.slice(0, 3) },
          'dropping invalid worker message',
        );
        return;
      }
      parsed = res.data;
    } catch {
      return;
    }
    if (parsed.runId !== runId) return;
    if (parsed.type === 'run.snapshot') parsed.snapshot.viewers = r.viewers.size; // the hub knows best
    this.track(r, parsed);
    const text = JSON.stringify(parsed);
    for (const v of r.viewers) if (v.socket.readyState === OPEN) v.socket.send(text);
  }

  /** Keep the cached snapshot roughly current so late joiners see the right state before the worker answers. */
  private track(r: Room, m: ServerMessage) {
    if (m.type === 'run.snapshot') {
      r.lastSnapshot = m.snapshot;
      return;
    }
    const s = r.lastSnapshot;
    if (!s) return;
    switch (m.type) {
      case 'run.status':
      case 'run.finished':
        s.status = m.status;
        break;
      case 'gate.mode':
        s.mode = m.mode;
        s.speedMs = m.speedMs;
        break;
      case 'frame.meta':
        s.frameMeta = m.meta;
        break;
      case 'run.cost':
        s.costUsd = m.costUsd;
        break;
      case 'scenario.updated': {
        const i = s.scenarios.findIndex((x) => x.id === m.scenario.id);
        if (i >= 0) s.scenarios[i] = m.scenario;
        else s.scenarios.push(m.scenario);
        if (m.scenario.status === 'running') s.currentScenarioId = m.scenario.id;
        break;
      }
      case 'feature.updated': {
        const i = s.features.findIndex((x) => x.id === m.feature.id);
        if (i >= 0) s.features[i] = m.feature;
        else s.features.push(m.feature);
        break;
      }
      case 'action.pending':
        s.pendingAction = m.action;
        break;
      case 'action.completed':
        if (s.pendingAction?.id === m.actionId) s.pendingAction = null;
        break;
      case 'human.question':
        s.question = { questionId: m.questionId, scenarioId: m.scenarioId, question: m.question };
        break;
      case 'human.question_closed':
        if (s.question?.questionId === m.questionId) s.question = null;
        break;
      case 'feature.briefing':
        s.briefing = m.briefing;
        s.featureResults = null;
        s.currentFeatureId = m.briefing.featureRowId;
        break;
      case 'feature.finished':
        s.featureResults = m.results;
        break;
    }
  }

  // ── viewer side ──────────────────────────────────────────────────────────
  attachViewer(runId: string, viewer: Viewer) {
    const r = this.room(runId);
    r.viewers.add(viewer);
    const send = (body: ServerMessageBody) => viewer.socket.send(JSON.stringify(envelope(runId, body)));
    send({ type: 'worker.online', online: !!r.worker });
    if (r.lastSnapshot)
      send({ type: 'run.snapshot', snapshot: { ...r.lastSnapshot, viewers: r.viewers.size } });
    if (r.lastFrame) viewer.socket.send(r.lastFrame);
    // viewer count first, so the snapshot the worker sends back already includes this viewer
    this.sendViewerCount(runId);
    this.toWorker(runId, { type: 'worker.request_snapshot' });
    return {
      message: (data: string | Uint8Array, isBinary: boolean) =>
        this.fromViewer(runId, viewer, data, isBinary),
      close: () => {
        r.viewers.delete(viewer);
        this.sendViewerCount(runId);
        this.gc(runId);
      },
    };
  }

  private fromViewer(runId: string, viewer: Viewer, data: string | Uint8Array, isBinary: boolean) {
    if (isBinary) return;
    const reply = (message: string) =>
      viewer.socket.send(JSON.stringify(envelope(runId, { type: 'error', message })));
    let msg: ClientMessage;
    try {
      const res = ClientMessage.safeParse(
        JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)),
      );
      if (!res.success) return reply('invalid message');
      msg = res.data;
    } catch {
      return reply('invalid JSON');
    }
    if (msg.runId !== runId) return reply('wrong run');
    if (REVIEWER_ONLY.has(msg.type) && viewer.role !== 'reviewer')
      return reply('read-only: you need write access to the repository to control this run');
    const r = this.rooms.get(runId);
    if (!r?.worker || r.worker.readyState !== OPEN) return reply('the worker for this run is not connected');
    const noisy =
      msg.type === 'input.wheel' ||
      (msg.type === 'input.mouse' && msg.kind === 'move') ||
      (msg.type === 'input.key' && msg.kind === 'up');
    if (!noisy) this.opts.onCommand?.(runId, viewer.login, redactInput(msg));
    r.worker.send(JSON.stringify({ actor: viewer.login, message: msg }));
  }

  /** Broadcast a hub-originated message (e.g. feedback.updated after a REST write). */
  toViewers(runId: string, body: ServerMessageBody) {
    const r = this.rooms.get(runId);
    if (!r) return;
    const text = JSON.stringify(envelope(runId, body));
    for (const v of r.viewers) if (v.socket.readyState === OPEN) v.socket.send(text);
  }

  private toWorker(
    runId: string,
    body: { type: 'viewers.count'; count: number } | { type: 'worker.request_snapshot' },
  ) {
    const w = this.rooms.get(runId)?.worker;
    if (w && w.readyState === OPEN) w.send(JSON.stringify(envelope(runId, body)));
  }

  private sendViewerCount(runId: string) {
    const r = this.rooms.get(runId);
    if (!r) return;
    const count = r.viewers.size;
    if (r.lastSnapshot) r.lastSnapshot.viewers = count;
    this.toWorker(runId, { type: 'viewers.count', count });
    this.toViewers(runId, { type: 'viewers.count', count });
  }

  closeAll() {
    for (const r of this.rooms.values()) {
      r.worker?.close(1001, 'server shutting down');
      for (const v of r.viewers) v.socket.close(1001, 'server shutting down');
    }
    this.rooms.clear();
  }
}

function redactInput(msg: ClientMessage): ClientMessage {
  if (msg.type === 'input.key' && (msg.text || msg.key.length === 1))
    return { ...msg, key: '•', code: '', text: msg.text ? '•' : undefined } as ClientMessage;
  return msg;
}
