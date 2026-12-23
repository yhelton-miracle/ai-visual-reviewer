import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { GateMode } from '@air/shared';
import {
  deriveMode,
  gateReducer,
  initialGateState,
  type FeatureDecision,
  type GateEvent,
  type GateState,
} from './reducer.ts';

export interface PendingAction {
  id: string;
  requiresApproval: boolean;
}

export type GateDecision =
  { proceed: true } | { proceed: false; kind: 'rejected' | 'skipped' | 'aborted'; reason: string };

export class GateAborted extends Error {
  constructor() {
    super('run aborted');
  }
}

interface GateEvents {
  mode: [GateMode, number];
  state: [GateState];
}

/**
 * Async wrapper around the pure reducer. The agent loop awaits `beforeAction`, the guided loop awaits
 * `waitFeatureDecision`, and viewer commands call the command methods.
 */
export class Gate extends EventEmitter<GateEvents> {
  private s: GateState;
  private timer: { id: string; t: NodeJS.Timeout } | null = null;
  private waiters = new Set<() => void>();
  private answers = new Map<string, (text: string | null) => void>();
  private lastMode: GateMode;

  constructor(startMode: 'playing' | 'paused', speedMs: number) {
    super();
    this.s = initialGateState(startMode, speedMs);
    this.lastMode = deriveMode(this.s);
  }

  get state(): GateState {
    return this.s;
  }
  get mode(): GateMode {
    return deriveMode(this.s);
  }
  get speedMs(): number {
    return this.s.speedMs;
  }
  get aborted(): boolean {
    return this.s.aborted;
  }

  dispatch(e: GateEvent): void {
    this.s = gateReducer(this.s, e);
    const p = this.s.pending;
    // (Re)start the playing-mode delay whenever an action is delaying without a running timer.
    if (p?.phase === 'delaying' && this.timer?.id !== p.id) {
      if (this.timer) clearTimeout(this.timer.t);
      const id = p.id;
      this.timer = {
        id,
        t: setTimeout(() => {
          this.timer = null;
          this.dispatch({ type: 'DELAY_ELAPSED', id });
        }, this.s.speedMs),
      };
    } else if (this.timer && (p?.phase !== 'delaying' || p.id !== this.timer.id)) {
      clearTimeout(this.timer.t);
      this.timer = null;
    }
    const mode = deriveMode(this.s);
    if (mode !== this.lastMode) {
      this.lastMode = mode;
      this.emit('mode', mode, this.s.speedMs);
    }
    this.emit('state', this.s);
    for (const w of [...this.waiters]) w();
  }

  private waitFor<T>(pick: (s: GateState) => T | undefined): Promise<T> {
    return new Promise((resolve) => {
      const check = () => {
        const v = pick(this.s);
        if (v !== undefined) {
          this.waiters.delete(check);
          resolve(v);
        }
      };
      this.waiters.add(check);
      check();
    });
  }

  /** Called by the agent loop before every mutating tool. */
  async beforeAction(a: PendingAction): Promise<GateDecision> {
    if (this.s.aborted) return { proceed: false, kind: 'aborted', reason: 'aborted' };
    this.dispatch({ type: 'ACTION_PENDING', id: a.id, requiresApproval: a.requiresApproval });
    return this.waitFor<GateDecision>((s) => {
      const p = s.pending;
      if (s.aborted) return { proceed: false, kind: 'aborted', reason: 'aborted' };
      if (!p || p.id !== a.id) return { proceed: false, kind: 'skipped', reason: 'superseded' };
      if (p.phase === 'released') return { proceed: true };
      if (p.phase === 'rejected') return { proceed: false, kind: 'rejected', reason: p.reason ?? 'rejected' };
      if (p.phase === 'cancelled')
        return {
          proceed: false,
          kind: p.reason === 'aborted' ? 'aborted' : 'skipped',
          reason: p.reason ?? 'skipped',
        };
      return undefined;
    });
  }

  afterAction(id: string): void {
    this.dispatch({ type: 'ACTION_DONE', id });
  }

  // ---- viewer commands ----
  play() {
    this.dispatch({ type: 'PLAY' });
  }
  pause() {
    this.dispatch({ type: 'PAUSE' });
  }
  step() {
    this.dispatch({ type: 'STEP' });
  }
  setSpeed(ms: number) {
    this.dispatch({ type: 'SET_SPEED', ms });
  }
  decide(actionId: string, approve: boolean, reason?: string) {
    this.dispatch({ type: 'DECIDE', id: actionId, approve, ...(reason ? { reason } : {}) });
  }
  takeoverStart() {
    this.dispatch({ type: 'TAKEOVER_START' });
  }
  /** Returns true if a takeover actually ended (callers then bump the snapshot generation). */
  takeoverEnd(): boolean {
    const was = this.s.takeover;
    this.dispatch({ type: 'TAKEOVER_END' });
    return was;
  }
  abort() {
    this.dispatch({ type: 'ABORT' });
    for (const [, r] of this.answers) r(null);
    this.answers.clear();
  }
  skipScenario() {
    const q = this.s.question;
    this.dispatch({ type: 'SKIP_SCENARIO' });
    if (q) this.answers.get(q)?.(null);
  }
  scenarioStarted() {
    this.dispatch({ type: 'SCENARIO_START' });
  }
  get skipRequested(): boolean {
    return this.s.skipScenario || this.s.skipFeature !== null;
  }

  // ---- ask_human ----
  /** Resolves with the answer, or null on timeout / skip / abort. */
  askHuman(timeoutMs: number): { questionId: string; answer: Promise<string | null> } {
    const questionId = randomUUID();
    const answer = new Promise<string | null>((resolve) => {
      const t = setTimeout(() => finish(null), timeoutMs);
      const finish = (text: string | null) => {
        clearTimeout(t);
        this.answers.delete(questionId);
        if (this.s.question === questionId) this.dispatch({ type: 'ANSWER', questionId });
        resolve(text);
      };
      this.answers.set(questionId, finish);
    });
    this.dispatch({ type: 'ASK_HUMAN', questionId });
    return { questionId, answer };
  }
  answer(questionId: string, text: string): boolean {
    const r = this.answers.get(questionId);
    if (!r) return false;
    r(text);
    return true;
  }

  // ---- guided review (§5.21) ----
  enterBriefing() {
    this.dispatch({ type: 'BRIEFING' });
  }
  enterFeatureReview() {
    this.dispatch({ type: 'FEATURE_REVIEW' });
  }
  startFeature(afterBriefing: 'playing' | 'paused', actor: string) {
    this.dispatch({ type: 'START_FEATURE', afterBriefing, actor });
  }
  skipFeature(reason: string, actor: string) {
    const q = this.s.question;
    this.dispatch({ type: 'SKIP_FEATURE', reason, actor });
    if (q) this.answers.get(q)?.(null);
  }
  rerunFeature(afterBriefing: 'playing' | 'paused', actor: string, instruction?: string) {
    this.dispatch({ type: 'RERUN_FEATURE', afterBriefing, actor, ...(instruction ? { instruction } : {}) });
  }
  nextFeature(actor: string) {
    this.dispatch({ type: 'NEXT_FEATURE', actor });
  }
  get featureSkipRequested(): { reason: string; actor: string } | null {
    return this.s.skipFeature;
  }

  /** Waits for start/skip (briefing) or rerun/next (review). Throws GateAborted on abort. */
  async waitFeatureDecision(signal?: AbortSignal): Promise<FeatureDecision> {
    const d = await this.waitFor<FeatureDecision | 'aborted' | 'cancelled'>((s) =>
      s.aborted ? 'aborted' : signal?.aborted ? 'cancelled' : (s.featureDecision ?? undefined),
    );
    if (d === 'aborted') throw new GateAborted();
    if (d === 'cancelled') throw signal?.reason ?? new Error('cancelled');
    this.dispatch({ type: 'FEATURE_DECISION_CONSUMED' });
    return d;
  }

  /** Wake waiters (used when an external AbortSignal fires). */
  poke() {
    for (const w of [...this.waiters]) w();
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer.t);
    this.timer = null;
    this.removeAllListeners();
  }
}
