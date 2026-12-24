import {
  envelope,
  type ActionView,
  type AiReviewConfig,
  type BriefingPayload,
  type ClientMessage,
  type FeatureResult,
  type FeatureView,
  type FrameMeta,
  type LogEntry,
  type Plan,
  type RunSnapshot,
  type RunStatus,
  type ScenarioView,
  type ServerMessage,
  type ServerMessageBody,
} from '@air/shared';
import { Gate } from '../gate/gate.ts';
import type { Recorder } from './recorder.ts';

export interface RunSink {
  send(msg: ServerMessage): void;
  frame?(buf: Uint8Array): void;
}

export interface InputHandler {
  (msg: Extract<ClientMessage, { type: 'input.mouse' | 'input.wheel' | 'input.key' }>): Promise<void>;
}

const MAX_LOGS = 300;

/** Owns a run's live state. Viewer commands come in through `handle`; state changes go out through sinks. */
/** A reviewer answer or instruction, kept so the agent does not ask the same thing in the next scenario. */
export interface ReviewerNote {
  kind: 'answer' | 'instruction' | 'rerun';
  /** Title of the scenario it was given in (null: given between scenarios). */
  scenario: string | null;
  question?: string;
  text: string;
}

const MAX_NOTES = 20;
const clip = (t: string) => (t.length > 500 ? `${t.slice(0, 500)}…` : t);

/** The intro block for a new scenario, or '' when the reviewer has said nothing yet. */
export function reviewerNotesBlock(notes: readonly ReviewerNote[], skip?: string): string {
  const lines = notes
    .filter((n) => !(n.kind === 'rerun' && n.text === skip?.trim()))
    .map((n) => {
      const where = n.scenario ? `[${n.scenario}] ` : '';
      if (n.kind === 'answer')
        return `- ${where}You asked: ${n.question ?? '?'} → Reviewer answered: ${n.text}`;
      return `- ${where}Reviewer instruction${n.kind === 'rerun' ? ' (re-run)' : ''}: ${n.text}`;
    });
  if (!lines.length) return '';
  return [
    'What the human reviewer already told you earlier in this run. Treat it as known: do not ask the same',
    'question again. Ask again only if what you see now clearly differs from what the answer described.',
    ...lines,
  ].join('\n');
}

export class RunController {
  readonly runId: string;
  readonly config: AiReviewConfig;
  readonly plan: Plan;
  readonly gate: Gate;
  readonly recorder: Recorder;
  private sinks = new Set<RunSink>();

  status: RunStatus = 'running';
  scenarios = new Map<string, ScenarioView>();
  features = new Map<string, FeatureView>();
  currentScenarioId: string | null = null;
  currentFeatureId: string | null = null;
  pendingAction: ActionView | null = null;
  question: { questionId: string; scenarioId: string; question: string } | null = null;
  briefing: BriefingPayload | null = null;
  featureResults: FeatureResult[] | null = null;
  logs: LogEntry[] = [];
  frameMeta: FrameMeta | null = null;
  viewers = 0;
  costUsd = 0;
  private instructions: string[] = [];
  /** What the reviewer told the agent during this run: carried into every later scenario. */
  readonly reviewerNotes: ReviewerNote[] = [];
  inputHandler: InputHandler | null = null;
  onViewersChanged: ((n: number) => void) | null = null;
  onTakeoverEnded: (() => void) | null = null;
  /** Commands log (for the terminal / audit). */
  onCommand: ((actor: string, msg: ClientMessage) => void) | null = null;

  constructor(opts: { runId: string; config: AiReviewConfig; plan: Plan; recorder: Recorder }) {
    this.runId = opts.runId;
    this.config = opts.config;
    this.plan = opts.plan;
    this.recorder = opts.recorder;
    this.gate = new Gate(opts.config.review.startMode, opts.config.review.stepDelayMs);
    this.gate.on('mode', (mode, speedMs) => this.emit({ type: 'gate.mode', mode, speedMs }));
  }

  addSink(s: RunSink): () => void {
    this.sinks.add(s);
    return () => this.sinks.delete(s);
  }

  emit(body: ServerMessageBody): void {
    const msg = envelope(this.runId, body) as ServerMessage;
    for (const s of this.sinks) {
      try {
        s.send(msg);
      } catch {}
    }
  }

  frame(buf: Uint8Array): void {
    for (const s of this.sinks) s.frame?.(buf);
  }

  setStatus(status: RunStatus) {
    this.status = status;
    this.emit({ type: 'run.status', status });
  }

  setScenario(s: ScenarioView) {
    this.scenarios.set(s.id, s);
    this.emit({ type: 'scenario.updated', scenario: s });
  }

  setFeature(f: FeatureView) {
    this.features.set(f.id, f);
    this.emit({ type: 'feature.updated', feature: f });
  }

  setCost(total: number) {
    this.costUsd = total;
    this.emit({ type: 'run.cost', costUsd: total });
  }

  setFrameMeta(meta: FrameMeta) {
    this.frameMeta = meta;
    this.emit({ type: 'frame.meta', meta });
  }

  log(entry: LogEntry) {
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
  }

  /** Errors/warnings are persisted for the report (capped so a noisy page cannot flood the DB). */
  private persistedLogs = 0;
  private persistLog(type: 'log.console' | 'log.network', payload: Record<string, unknown>) {
    if (this.persistedLogs >= 500) return;
    this.persistedLogs++;
    void this.recorder.appendEvent(type, { ...payload, scenarioId: this.currentScenarioId }).catch(() => {});
  }

  consoleLog(level: string, text: string, url: string) {
    if (level === 'error' || level === 'warning')
      this.persistLog('log.console', { level, text: text.slice(0, 2000), url });
    this.log({ kind: 'console', ts: Date.now(), level, text, url });
    this.emit({ type: 'log.console', level, text, url });
  }

  networkLog(method: string, url: string, status: number | null, failure?: string) {
    if (failure || (status !== null && status >= 400))
      this.persistLog('log.network', {
        method,
        url: url.slice(0, 2000),
        status,
        ...(failure ? { failure } : {}),
      });
    this.log({ kind: 'network', ts: Date.now(), method, url, status, ...(failure ? { failure } : {}) });
    this.emit({ type: 'log.network', method, url, status, ...(failure ? { failure } : {}) });
  }

  agentText(scenarioId: string, text: string) {
    this.log({ kind: 'agent', ts: Date.now(), scenarioId, text });
    this.emit({ type: 'agent.text', scenarioId, text });
  }

  systemLog(text: string) {
    this.log({ kind: 'system', ts: Date.now(), text });
  }

  /** Human instructions queued for the agent's next turn (§5.6). */
  drainInstructions(): string[] {
    return this.instructions.splice(0);
  }
  queueInstruction(text: string) {
    this.instructions.push(text);
  }
  /** Keeps a reviewer answer or instruction for the scenarios still to come (newest last, capped). */
  rememberNote(note: Omit<ReviewerNote, 'scenario'> & { scenario?: string | null }) {
    const text = note.text.trim();
    if (!text) return;
    const scenario =
      note.scenario ??
      (this.currentScenarioId ? this.scenarios.get(this.currentScenarioId)?.title : null) ??
      null;
    this.reviewerNotes.push({
      ...note,
      text: clip(text),
      scenario,
      ...(note.question ? { question: clip(note.question) } : {}),
    });
    if (this.reviewerNotes.length > MAX_NOTES)
      this.reviewerNotes.splice(0, this.reviewerNotes.length - MAX_NOTES);
  }

  snapshot(): RunSnapshot {
    return {
      status: this.status,
      mode: this.gate.mode,
      speedMs: this.gate.speedMs,
      scenarios: [...this.scenarios.values()].sort((a, b) => a.ord - b.ord || a.attempt - b.attempt),
      features: [...this.features.values()].sort((a, b) => a.ord - b.ord),
      currentScenarioId: this.currentScenarioId,
      currentFeatureId: this.currentFeatureId,
      pendingAction: this.pendingAction,
      question: this.question,
      briefing: this.briefing,
      featureResults: this.featureResults,
      logs: this.logs.slice(-100),
      frameMeta: this.frameMeta,
      viewers: this.viewers,
      costUsd: this.costUsd,
    };
  }

  sendSnapshot() {
    this.emit({ type: 'run.snapshot', snapshot: this.snapshot() });
  }

  setViewers(n: number) {
    this.viewers = n;
    this.onViewersChanged?.(n);
  }

  /** Viewer → worker commands, already authorized by the hub. */
  async handle(actor: string, msg: ClientMessage): Promise<void> {
    this.onCommand?.(actor, msg);
    const noisy =
      msg.type === 'input.wheel' ||
      (msg.type === 'input.mouse' && msg.kind === 'move') ||
      (msg.type === 'input.key' && msg.kind === 'up');
    if (!noisy)
      void this.recorder.appendEvent(
        msg.type === 'control' ? `control.${msg.cmd}` : msg.type,
        stripInput(msg),
        actor,
      );
    const g = this.gate;
    const after = this.config.review.afterBriefing;
    switch (msg.type) {
      case 'control':
        switch (msg.cmd) {
          case 'play':
            return g.play();
          case 'pause':
            return g.pause();
          case 'step':
            return g.step();
          case 'abort':
            return g.abort();
          case 'skip_scenario':
            return g.skipScenario();
          case 'takeover_start':
            return g.takeoverStart();
          case 'takeover_end':
            if (g.takeoverEnd()) this.onTakeoverEnded?.();
            return;
          case 'set_speed':
            return g.setSpeed(msg.speedMs ?? g.speedMs);
          case 'start_feature':
            return g.startFeature(after, actor);
          case 'skip_feature':
            return g.skipFeature(msg.reason?.trim() || 'skipped by reviewer', actor);
          case 'rerun_feature':
            if (msg.instruction?.trim())
              this.rememberNote({ kind: 'rerun', text: msg.instruction, scenario: null });
            return g.rerunFeature(after, actor, msg.instruction?.trim() || undefined);
          case 'next_feature':
            return g.nextFeature(actor);
        }
        return;
      case 'decision':
        return g.decide(msg.actionId, msg.approve, msg.reason);
      case 'instruct':
        this.queueInstruction(msg.text);
        this.rememberNote({ kind: 'instruction', text: msg.text });
        this.systemLog(`instruction from ${actor}: ${msg.text}`);
        return;
      case 'answer':
        g.answer(msg.questionId, msg.text);
        return;
      case 'input.mouse':
      case 'input.wheel':
      case 'input.key':
        if (g.mode === 'takeover' && this.inputHandler) await this.inputHandler(msg);
        return;
    }
  }

  dispose() {
    this.gate.dispose();
    this.sinks.clear();
  }
}

function stripInput(msg: ClientMessage): unknown {
  if (msg.type === 'input.key') return { kind: msg.kind, key: msg.key.length === 1 ? '•' : msg.key };
  if (msg.type === 'input.mouse' && msg.kind === 'move') return { kind: 'move' };
  return msg;
}
