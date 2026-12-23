import {
  decodeFrame,
  envelope,
  ServerMessage,
  type ActionView,
  type BriefingPayload,
  type ClientMessageBody,
  type ControlCmd,
  type DeliveryView,
  type FeatureResult,
  type FeatureView,
  type FeedbackView,
  type FrameMeta,
  type GateMode,
  type LogEntry,
  type RunSnapshot,
  type RunStatus,
  type ScenarioView,
  type ViewerRole,
} from '@air/shared';

export type Connection = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'denied';

export interface TimelineItem {
  action: ActionView;
  state: 'pending' | 'running' | 'ok' | 'error';
  error?: string;
  screenshotUrl?: string;
  at: number;
}

export interface AgentLine {
  scenarioId: string;
  text: string;
  at: number;
  kind: 'say' | 'think' | 'check-pass' | 'check-fail' | 'system';
}

export interface TokenResponse {
  token: string;
  role: ViewerRole;
  wsUrl: string;
}

type FrameListener = (jpeg: Uint8Array, seq: number) => void;

const MAX_TIMELINE = 300;
const MAX_AGENT = 300;
const MAX_LOGS = 300;

/**
 * Live state of one run (§5.12). Owns the WebSocket: fetches a short-lived token, connects, zod-parses
 * every message, reconnects with exponential backoff and re-applies `run.snapshot` on reconnect. Frames go
 * to listeners, never into reactive state.
 */
export function createRunStore(runId: string, fetchToken: () => Promise<TokenResponse>) {
  const s = $state({
    connection: 'connecting' as Connection,
    workerOnline: false,
    role: 'viewer' as ViewerRole,
    status: 'running' as RunStatus,
    mode: 'paused' as GateMode,
    speedMs: 0,
    scenarios: [] as ScenarioView[],
    features: [] as FeatureView[],
    currentScenarioId: null as string | null,
    currentFeatureId: null as string | null,
    pendingAction: null as ActionView | null,
    question: null as RunSnapshot['question'],
    briefing: null as BriefingPayload | null,
    featureResults: null as FeatureResult[] | null,
    logs: [] as LogEntry[],
    frameMeta: null as FrameMeta | null,
    viewers: 0,
    costUsd: 0,
    timeline: [] as TimelineItem[],
    agent: [] as AgentLine[],
    feedback: [] as FeedbackView[],
    deliveries: [] as DeliveryView[],
    lastError: null as { message: string; at: number } | null,
    hasFrame: false,
    fps: 0,
  });

  let ws: WebSocket | null = null;
  let attempt = 0;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- listeners are not reactive state
  const frameListeners = new Set<FrameListener>();
  let frameCount = 0;
  /** Newest JPEG frame, kept for "attach current screen" (not reactive). */
  let lastJpeg: Uint8Array | null = null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not state
  const scenarioStart = new Map<string, number>();
  const fpsTimer = setInterval(() => {
    s.fps = frameCount;
    frameCount = 0;
  }, 1000);

  function applySnapshot(snap: RunSnapshot) {
    s.status = snap.status;
    s.mode = snap.mode;
    s.speedMs = snap.speedMs;
    s.scenarios = snap.scenarios;
    s.features = snap.features;
    s.currentScenarioId = snap.currentScenarioId;
    s.currentFeatureId = snap.currentFeatureId;
    s.pendingAction = snap.pendingAction;
    s.question = snap.question;
    s.briefing = snap.briefing;
    s.featureResults = snap.featureResults;
    s.logs = snap.logs;
    s.frameMeta = snap.frameMeta;
    s.viewers = snap.viewers;
    s.costUsd = snap.costUsd;
    if (snap.pendingAction && !s.timeline.some((t) => t.action.id === snap.pendingAction!.id)) {
      s.timeline.push({ action: snap.pendingAction, state: 'pending', at: Date.now() });
    }
  }

  function upsert<T extends { id: string }>(list: T[], item: T) {
    const i = list.findIndex((x) => x.id === item.id);
    if (i >= 0) list[i] = item;
    else list.push(item);
  }

  function pushCapped<T>(list: T[], item: T, max: number) {
    list.push(item);
    if (list.length > max) list.splice(0, list.length - max);
  }

  function classify(text: string): AgentLine['kind'] {
    if (text.startsWith('💭')) return 'think';
    if (text.startsWith('✅')) return 'check-pass';
    if (text.startsWith('❌')) return 'check-fail';
    return 'say';
  }

  function onMessage(m: ServerMessage) {
    switch (m.type) {
      case 'run.snapshot':
        applySnapshot(m.snapshot);
        break;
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
      case 'scenario.updated':
        upsert(s.scenarios, m.scenario);
        if (m.scenario.status === 'running') {
          s.currentScenarioId = m.scenario.id;
          if (!scenarioStart.has(m.scenario.id)) scenarioStart.set(m.scenario.id, m.ts);
        }
        break;
      case 'feature.updated':
        upsert(s.features, m.feature);
        break;
      case 'action.pending':
        s.pendingAction = m.action;
        pushCapped(s.timeline, { action: m.action, state: 'pending', at: m.ts }, MAX_TIMELINE);
        break;
      case 'action.started': {
        const t = s.timeline.findLast((x) => x.action.id === m.actionId);
        if (t) t.state = 'running';
        break;
      }
      case 'action.completed': {
        const t = s.timeline.findLast((x) => x.action.id === m.actionId);
        if (t) {
          t.state = m.ok ? 'ok' : 'error';
          if (m.error) t.error = m.error;
          if (m.screenshotUrl) t.screenshotUrl = m.screenshotUrl;
        }
        if (s.pendingAction?.id === m.actionId) s.pendingAction = null;
        break;
      }
      case 'agent.text':
        pushCapped(
          s.agent,
          { scenarioId: m.scenarioId, text: m.text, at: m.ts, kind: classify(m.text) },
          MAX_AGENT,
        );
        break;
      case 'human.question':
        s.question = { questionId: m.questionId, scenarioId: m.scenarioId, question: m.question };
        break;
      case 'human.question_closed':
        if (s.question?.questionId === m.questionId) s.question = null;
        break;
      case 'log.console':
        pushCapped(s.logs, { kind: 'console', ts: m.ts, level: m.level, text: m.text, url: m.url }, MAX_LOGS);
        break;
      case 'log.network':
        pushCapped(
          s.logs,
          {
            kind: 'network',
            ts: m.ts,
            method: m.method,
            url: m.url,
            status: m.status,
            ...(m.failure ? { failure: m.failure } : {}),
          },
          MAX_LOGS,
        );
        break;
      case 'viewers.count':
        s.viewers = m.count;
        break;
      case 'run.cost':
        s.costUsd = m.costUsd;
        break;
      case 'feature.briefing':
        s.briefing = m.briefing;
        s.featureResults = null;
        s.currentFeatureId = m.briefing.featureRowId;
        break;
      case 'feature.finished':
        s.featureResults = m.results;
        break;
      case 'feedback.updated':
        if (m.deleted && m.feedbackId) s.feedback = s.feedback.filter((f) => f.id !== m.feedbackId);
        else if (m.feedback) upsert(s.feedback, m.feedback);
        break;
      case 'worker.online':
        s.workerOnline = m.online;
        break;
      case 'error':
        s.lastError = { message: m.message, at: Date.now() };
        break;
      case 'delivery.updated':
        upsert(s.deliveries, m.delivery);
        break;
      case 'worker.request_snapshot':
        break;
    }
  }

  async function connect() {
    if (stopped) return;
    let tok: TokenResponse;
    try {
      tok = await fetchToken();
    } catch (e) {
      if (e instanceof Response && (e.status === 401 || e.status === 403)) {
        s.connection = 'denied';
        return;
      }
      scheduleRetry();
      return;
    }
    s.role = tok.role;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a one-off value, not state
    const url = new URL(`/ws/runs/${runId}`, tok.wsUrl);
    url.searchParams.set('token', tok.token);
    const sock = new WebSocket(url);
    sock.binaryType = 'arraybuffer';
    ws = sock;
    sock.onopen = () => {
      attempt = 0;
      s.connection = 'open';
    };
    sock.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        const f = decodeFrame(ev.data);
        if (!f) return;
        frameCount++;
        lastJpeg = f.jpeg;
        if (!s.hasFrame) s.hasFrame = true;
        for (const l of frameListeners) l(f.jpeg, f.seq);
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const r = ServerMessage.safeParse(raw);
      if (r.success) onMessage(r.data);
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      ws = null;
      if (stopped) {
        s.connection = 'closed';
        return;
      }
      if (ev.code === 4401 || ev.code === 4403) {
        // token expired or not allowed: try once more with a fresh token, then give up
        if (attempt > 2) {
          s.connection = 'denied';
          return;
        }
      }
      scheduleRetry();
    };
  }

  function scheduleRetry() {
    if (stopped) return;
    s.connection = 'reconnecting';
    const delay = Math.min(10_000, 400 * 2 ** attempt++) + Math.random() * 250;
    retryTimer = setTimeout(connect, delay);
  }

  function send(body: ClientMessageBody): boolean {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(envelope(runId, body)));
    return true;
  }

  const store = {
    get state() {
      return s;
    },
    get canControl() {
      return s.role === 'reviewer' && s.connection === 'open' && s.workerOnline;
    },
    start() {
      stopped = false;
      void connect();
    },
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(fpsTimer);
      ws?.close(1000);
      ws = null;
    },
    /** Force a reconnect now (e.g. after the network comes back). */
    reconnect() {
      if (retryTimer) clearTimeout(retryTimer);
      attempt = 0;
      ws?.close(4000);
      ws = null;
      void connect();
    },
    onFrame(l: FrameListener) {
      frameListeners.add(l);
      return () => frameListeners.delete(l);
    },
    send,
    control(
      cmd: ControlCmd,
      extra: { speedMs?: number; instruction?: string; reason?: string; featureId?: string } = {},
    ) {
      return send({ type: 'control', cmd, ...extra });
    },
    decide(actionId: string, approve: boolean, reason?: string) {
      return send({ type: 'decision', actionId, approve, ...(reason ? { reason } : {}) });
    },
    instruct(text: string) {
      return send({ type: 'instruct', text });
    },
    answer(questionId: string, text: string) {
      return send({ type: 'answer', questionId, text });
    },
    dismissError() {
      s.lastError = null;
    },
    setFeedback(list: FeedbackView[]) {
      s.feedback = list;
    },
    upsertFeedback(f: FeedbackView) {
      upsert(s.feedback, f);
    },
    removeFeedback(id: string) {
      s.feedback = s.feedback.filter((f) => f.id !== id);
    },
    upsertFeature(f: FeatureView) {
      upsert(s.features, f);
    },
    setDeliveries(list: DeliveryView[]) {
      s.deliveries = list;
    },
    /** The newest frame as a JPEG blob (null before the first frame). */
    currentFrame(): Blob | null {
      return lastJpeg ? new Blob([lastJpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }) : null;
    },
    /** Milliseconds since the current scenario started (≈ position in its recording). */
    videoOffsetMs(): number | null {
      const id = s.currentScenarioId;
      const t = id ? scenarioStart.get(id) : undefined;
      return t ? Math.max(0, Date.now() - t) : null;
    },
  };
  return store;
}

export type RunStore = ReturnType<typeof createRunStore>;
