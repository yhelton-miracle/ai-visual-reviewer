import { afterEach, describe, expect, it, vi } from 'vitest';
import { Gate } from '../src/gate/gate.ts';
import {
  deriveMode,
  gateReducer,
  initialGateState,
  TAKEOVER_NOTE,
  type GateEvent,
  type GateState,
} from '../src/gate/reducer.ts';

const run = (s: GateState, ...evs: GateEvent[]) => evs.reduce(gateReducer, s);
const paused = () => initialGateState('paused', 800);
const playing = () => initialGateState('playing', 800);
const pend = (id = 'a', requiresApproval = false): GateEvent => ({
  type: 'ACTION_PENDING',
  id,
  requiresApproval,
});

describe('gate reducer', () => {
  it('paused: waits for play or step', () => {
    let s = run(paused(), pend());
    expect(s.pending?.phase).toBe('waiting');
    expect(deriveMode(s)).toBe('paused');
    s = run(s, { type: 'PLAY' });
    expect(s.pending?.phase).toBe('delaying');
    expect(deriveMode(s)).toBe('playing');
  });

  it('playing: delays, then releases', () => {
    let s = run(playing(), pend());
    expect(s.pending?.phase).toBe('delaying');
    s = run(s, { type: 'DELAY_ELAPSED', id: 'a' });
    expect(s.pending?.phase).toBe('released');
  });

  it('pause during the delay switches to waiting', () => {
    let s = run(playing(), pend(), { type: 'PAUSE' });
    expect(s.pending?.phase).toBe('waiting');
    s = run(s, { type: 'DELAY_ELAPSED', id: 'a' });
    expect(s.pending?.phase).toBe('waiting');
  });

  it('step releases exactly one action, then returns to paused', () => {
    let s = run(paused(), pend(), { type: 'STEP' });
    expect(s.pending?.phase).toBe('released');
    expect(deriveMode(s)).toBe('stepping');
    s = run(s, { type: 'ACTION_DONE', id: 'a' }, pend('b'));
    expect(s.pending?.phase).toBe('waiting');
    expect(deriveMode(s)).toBe('paused');
  });

  it('step before an action is pending gives one credit', () => {
    let s = run(paused(), { type: 'STEP' });
    expect(deriveMode(s)).toBe('stepping');
    s = run(s, pend());
    expect(s.pending?.phase).toBe('released');
    s = run(s, { type: 'ACTION_DONE', id: 'a' });
    expect(deriveMode(s)).toBe('paused');
  });

  it('step while playing pauses after the stepped action', () => {
    let s = run(playing(), pend(), { type: 'STEP' });
    expect(s.pending?.phase).toBe('released');
    s = run(s, { type: 'ACTION_DONE', id: 'a' });
    expect(s.base).toBe('paused');
  });

  it('approval is required even in playing mode', () => {
    let s = run(playing(), pend('a', true));
    expect(s.pending?.phase).toBe('waiting');
    expect(deriveMode(s)).toBe('awaiting_approval');
    s = run(s, { type: 'DELAY_ELAPSED', id: 'a' }, { type: 'STEP' });
    expect(s.pending?.phase).toBe('waiting');
    s = run(s, { type: 'DECIDE', id: 'a', approve: true });
    expect(s.pending?.phase).toBe('released');
  });

  it('reject → rejected with reason', () => {
    const s = run(paused(), pend('a', true), {
      type: 'DECIDE',
      id: 'a',
      approve: false,
      reason: 'wrong note',
    });
    expect(s.pending).toMatchObject({ phase: 'rejected', reason: 'wrong note' });
  });

  it('decisions for other ids are ignored', () => {
    const s = run(paused(), pend('a', true), { type: 'DECIDE', id: 'zzz', approve: true });
    expect(s.pending?.phase).toBe('waiting');
  });

  it('takeover holds actions and rejects them with a re-snapshot note on hand-back', () => {
    let s = run(playing(), { type: 'TAKEOVER_START' }, pend());
    expect(deriveMode(s)).toBe('takeover');
    expect(s.pending?.phase).toBe('waiting');
    s = run(
      s,
      { type: 'DELAY_ELAPSED', id: 'a' },
      { type: 'STEP' },
      { type: 'DECIDE', id: 'a', approve: true },
    );
    expect(s.pending?.phase).not.toBe('released');
    s = run(s, { type: 'TAKEOVER_END' });
    expect(s.pending).toMatchObject({ phase: 'rejected', reason: TAKEOVER_NOTE });
    expect(deriveMode(s)).not.toBe('takeover');
  });

  it('abort cancels the pending action and is terminal', () => {
    let s = run(paused(), pend(), { type: 'ABORT' });
    expect(s.pending).toMatchObject({ phase: 'cancelled', reason: 'aborted' });
    s = run(s, { type: 'PLAY' }, pend('b'));
    expect(deriveMode(s)).toBe('aborted');
    expect(s.pending?.id).toBe('a');
  });

  it('skip scenario cancels the pending action and future ones until the next scenario', () => {
    let s = run(paused(), pend(), { type: 'SKIP_SCENARIO' });
    expect(s.pending).toMatchObject({ phase: 'cancelled', reason: 'skipped' });
    s = run(s, { type: 'ACTION_DONE', id: 'a' }, pend('b'));
    expect(s.pending?.phase).toBe('cancelled');
    s = run(s, { type: 'ACTION_DONE', id: 'b' }, { type: 'SCENARIO_START' }, pend('c'));
    expect(s.pending?.phase).toBe('waiting');
  });

  it('ask_human blocks actions until answered', () => {
    let s = run(playing(), { type: 'ASK_HUMAN', questionId: 'q' });
    expect(deriveMode(s)).toBe('awaiting_human');
    s = run(s, { type: 'ANSWER', questionId: 'q' });
    expect(deriveMode(s)).toBe('playing');
  });

  describe('guided modes', () => {
    it('briefing refuses actions and ignores play/pause/step', () => {
      let s = run(paused(), { type: 'BRIEFING' }, pend());
      expect(deriveMode(s)).toBe('briefing');
      s = run(s, { type: 'PLAY' }, { type: 'STEP' }, { type: 'DELAY_ELAPSED', id: 'a' });
      expect(s.pending?.phase).toBe('waiting');
      expect(deriveMode(s)).toBe('briefing');
      expect(s.base).toBe('paused');
    });

    it('start_feature leaves briefing into afterBriefing mode', () => {
      const s = run(
        paused(),
        { type: 'BRIEFING' },
        { type: 'START_FEATURE', afterBriefing: 'playing', actor: 'me' },
      );
      expect(deriveMode(s)).toBe('playing');
      expect(s.featureDecision).toEqual({ kind: 'start', actor: 'me' });
    });

    it('skip_feature from briefing records the reason', () => {
      const s = run(
        paused(),
        { type: 'BRIEFING' },
        { type: 'SKIP_FEATURE', reason: 'not ready', actor: 'me' },
      );
      expect(s.featureDecision).toEqual({ kind: 'skip', reason: 'not ready', actor: 'me' });
    });

    it('skip_feature during testing cancels the pending action', () => {
      const s = run(paused(), pend(), { type: 'SKIP_FEATURE', reason: 'x', actor: 'me' });
      expect(s.pending?.phase).toBe('cancelled');
      expect(s.skipFeature).toEqual({ reason: 'x', actor: 'me' });
    });

    it('feature review: rerun and next; other commands ignored', () => {
      let s = run(
        paused(),
        { type: 'FEATURE_REVIEW' },
        { type: 'TAKEOVER_START' },
        { type: 'SKIP_SCENARIO' },
      );
      expect(deriveMode(s)).toBe('feature_review');
      expect(s.takeover).toBe(false);
      expect(
        run(s, { type: 'START_FEATURE', afterBriefing: 'playing', actor: 'me' }).featureDecision,
      ).toBeNull();
      const rerun = run(s, {
        type: 'RERUN_FEATURE',
        afterBriefing: 'playing',
        instruction: 'long name',
        actor: 'me',
      });
      expect(rerun.featureDecision).toEqual({ kind: 'rerun', instruction: 'long name', actor: 'me' });
      expect(deriveMode(rerun)).toBe('playing');
      s = run(s, { type: 'NEXT_FEATURE', actor: 'me' });
      expect(s.featureDecision).toEqual({ kind: 'next', actor: 'me' });
      expect(run(s, { type: 'FEATURE_DECISION_CONSUMED' }).featureDecision).toBeNull();
    });

    it('rerun/next are ignored outside feature review', () => {
      const s = run(
        paused(),
        { type: 'NEXT_FEATURE', actor: 'me' },
        { type: 'RERUN_FEATURE', afterBriefing: 'playing', actor: 'me' },
      );
      expect(s.featureDecision).toBeNull();
    });
  });
});

describe('Gate (async wrapper)', () => {
  afterEach(() => vi.useRealTimers());

  it('playing: resolves after speedMs', async () => {
    vi.useFakeTimers();
    const g = new Gate('playing', 500);
    let done = false;
    const p = g.beforeAction({ id: 'a', requiresApproval: false }).then((d) => {
      done = true;
      return d;
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toEqual({ proceed: true });
  });

  it('pause during delay then play restarts the delay', async () => {
    vi.useFakeTimers();
    const g = new Gate('playing', 500);
    const p = g.beforeAction({ id: 'a', requiresApproval: false });
    await vi.advanceTimersByTimeAsync(300);
    g.pause();
    await vi.advanceTimersByTimeAsync(2000);
    expect(g.state.pending?.phase).toBe('waiting');
    g.play();
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).toEqual({ proceed: true });
  });

  it('reject resolves with the reason; takeover end rejects with the note', async () => {
    const g = new Gate('paused', 0);
    const p = g.beforeAction({ id: 'a', requiresApproval: true });
    g.decide('a', false, 'nope');
    expect(await p).toEqual({ proceed: false, kind: 'rejected', reason: 'nope' });
    g.afterAction('a');
    g.takeoverStart();
    const p2 = g.beforeAction({ id: 'b', requiresApproval: false });
    expect(g.takeoverEnd()).toBe(true);
    expect(await p2).toEqual({ proceed: false, kind: 'rejected', reason: TAKEOVER_NOTE });
  });

  it('emits mode changes', () => {
    const g = new Gate('paused', 0);
    const modes: string[] = [];
    g.on('mode', (m) => modes.push(m));
    g.play();
    g.takeoverStart();
    g.takeoverEnd();
    g.abort();
    expect(modes).toEqual(['playing', 'takeover', 'playing', 'aborted']);
  });

  it('ask_human: answer, timeout, skip', async () => {
    vi.useFakeTimers();
    const g = new Gate('paused', 0);
    const q1 = g.askHuman(1000);
    expect(g.mode).toBe('awaiting_human');
    expect(g.answer(q1.questionId, 'Looks correct')).toBe(true);
    expect(await q1.answer).toBe('Looks correct');
    expect(g.mode).toBe('paused');
    const q2 = g.askHuman(1000);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await q2.answer).toBeNull();
    const q3 = g.askHuman(1000);
    g.skipScenario();
    expect(await q3.answer).toBeNull();
  });

  it('waitFeatureDecision resolves on start and throws on abort', async () => {
    const g = new Gate('paused', 0);
    g.enterBriefing();
    const d = g.waitFeatureDecision();
    g.startFeature('playing', 'me');
    expect(await d).toEqual({ kind: 'start', actor: 'me' });
    expect(g.mode).toBe('playing');
    g.enterFeatureReview();
    const d2 = g.waitFeatureDecision();
    g.abort();
    await expect(d2).rejects.toThrow('run aborted');
  });
});
