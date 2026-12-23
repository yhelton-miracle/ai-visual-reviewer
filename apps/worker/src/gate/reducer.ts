import type { GateMode } from '@air/shared';

/**
 * Pure control-gate state machine (§5.5, extended with guided-review modes in §5.21).
 * The async wrapper in gate.ts feeds events in and resolves waiters by inspecting the state.
 */

export type PendingPhase = 'waiting' | 'delaying' | 'released' | 'rejected' | 'cancelled';

export interface PendingState {
  id: string;
  requiresApproval: boolean;
  phase: PendingPhase;
  /** Why the action did not run (for the tool error returned to the LLM). */
  reason?: string;
  /** Released by `step` → after it completes the gate returns to paused. */
  stepped: boolean;
}

export type FeatureDecision =
  | { kind: 'start'; actor: string }
  | { kind: 'skip'; reason: string; actor: string }
  | { kind: 'rerun'; instruction?: string; actor: string }
  | { kind: 'next'; actor: string };

export interface GateState {
  base: 'playing' | 'paused';
  speedMs: number;
  pending: PendingState | null;
  /** One action may pass without waiting (a `step` arrived while nothing was pending). */
  stepCredit: boolean;
  takeover: boolean;
  question: string | null;
  feature: 'none' | 'briefing' | 'review';
  featureDecision: FeatureDecision | null;
  skipScenario: boolean;
  /** Skip the rest of the current feature (guided mode, during testing). */
  skipFeature: { reason: string; actor: string } | null;
  aborted: boolean;
}

export type GateEvent =
  | { type: 'ACTION_PENDING'; id: string; requiresApproval: boolean }
  | { type: 'DELAY_ELAPSED'; id: string }
  | { type: 'ACTION_DONE'; id: string }
  | { type: 'PLAY' }
  | { type: 'PAUSE' }
  | { type: 'STEP' }
  | { type: 'SET_SPEED'; ms: number }
  | { type: 'DECIDE'; id: string; approve: boolean; reason?: string }
  | { type: 'TAKEOVER_START' }
  | { type: 'TAKEOVER_END' }
  | { type: 'ABORT' }
  | { type: 'SKIP_SCENARIO' }
  | { type: 'SCENARIO_START' }
  | { type: 'ASK_HUMAN'; questionId: string }
  | { type: 'ANSWER'; questionId: string }
  | { type: 'BRIEFING' }
  | { type: 'FEATURE_REVIEW' }
  | { type: 'START_FEATURE'; afterBriefing: 'playing' | 'paused'; actor: string }
  | { type: 'SKIP_FEATURE'; reason: string; actor: string }
  | { type: 'RERUN_FEATURE'; instruction?: string; afterBriefing: 'playing' | 'paused'; actor: string }
  | { type: 'NEXT_FEATURE'; actor: string }
  | { type: 'FEATURE_DECISION_CONSUMED' };

export const TAKEOVER_NOTE = 'A human interacted with the page. Call snapshot before acting.';

export function initialGateState(startMode: 'playing' | 'paused', speedMs: number): GateState {
  return {
    base: startMode,
    speedMs,
    pending: null,
    stepCredit: false,
    takeover: false,
    question: null,
    feature: 'none',
    featureDecision: null,
    skipScenario: false,
    skipFeature: null,
    aborted: false,
  };
}

/** Mode shown to viewers, derived from the state. */
export function deriveMode(s: GateState): GateMode {
  if (s.aborted) return 'aborted';
  if (s.takeover) return 'takeover';
  if (s.feature === 'briefing') return 'briefing';
  if (s.feature === 'review') return 'feature_review';
  if (s.question) return 'awaiting_human';
  if (s.pending?.requiresApproval && s.pending.phase === 'waiting') return 'awaiting_approval';
  if (s.pending?.stepped || s.stepCredit) return 'stepping';
  return s.base;
}

function blocked(s: GateState): boolean {
  return s.takeover || s.feature !== 'none' || s.question !== null;
}

/** Re-evaluate a not-yet-decided pending action after a state change. */
function settle(s: GateState): GateState {
  const p = s.pending;
  if (!p || p.phase === 'released' || p.phase === 'rejected' || p.phase === 'cancelled') return s;
  if (blocked(s) || p.requiresApproval) return { ...s, pending: { ...p, phase: 'waiting' } };
  if (s.stepCredit) return { ...s, stepCredit: false, pending: { ...p, phase: 'released', stepped: true } };
  if (s.base === 'playing') return { ...s, pending: { ...p, phase: 'delaying' } };
  return { ...s, pending: { ...p, phase: 'waiting' } };
}

const featureMode = (s: GateState) => s.feature !== 'none';

export function gateReducer(s: GateState, e: GateEvent): GateState {
  if (s.aborted && e.type !== 'ACTION_DONE') return s;
  switch (e.type) {
    case 'ACTION_PENDING': {
      if (s.skipScenario || s.skipFeature)
        return {
          ...s,
          pending: {
            id: e.id,
            requiresApproval: e.requiresApproval,
            phase: 'cancelled',
            reason: 'skipped',
            stepped: false,
          },
        };
      return settle({
        ...s,
        pending: { id: e.id, requiresApproval: e.requiresApproval, phase: 'waiting', stepped: false },
      });
    }
    case 'DELAY_ELAPSED':
      if (s.pending?.id === e.id && s.pending.phase === 'delaying' && !blocked(s))
        return { ...s, pending: { ...s.pending, phase: 'released' } };
      return s;
    case 'ACTION_DONE':
      if (s.pending?.id !== e.id) return s;
      // stepping → paused (§5.5: step lets exactly one action through)
      return { ...s, pending: null, base: s.pending.stepped ? 'paused' : s.base };
    case 'PLAY':
      if (featureMode(s)) return s;
      return settle({ ...s, base: 'playing', stepCredit: false });
    case 'PAUSE':
      if (featureMode(s)) return s;
      return settle({ ...s, base: 'paused', stepCredit: false });
    case 'STEP': {
      if (featureMode(s)) return s;
      const next: GateState = { ...s, base: 'paused', stepCredit: true };
      return settle(next);
    }
    case 'SET_SPEED':
      return { ...s, speedMs: Math.max(0, Math.min(5000, e.ms)) };
    case 'DECIDE': {
      const p = s.pending;
      if (!p || p.id !== e.id || !p.requiresApproval || p.phase !== 'waiting' || blocked(s)) return s;
      return e.approve
        ? { ...s, pending: { ...p, phase: 'released' } }
        : { ...s, pending: { ...p, phase: 'rejected', reason: e.reason?.trim() || 'no reason given' } };
    }
    case 'TAKEOVER_START':
      if (featureMode(s)) return s;
      return settle({ ...s, takeover: true });
    case 'TAKEOVER_END': {
      if (!s.takeover) return s;
      const p = s.pending;
      // Any action proposed before/while the human acted used refs that may now be stale.
      const pending =
        p && (p.phase === 'waiting' || p.phase === 'delaying')
          ? { ...p, phase: 'rejected' as const, reason: TAKEOVER_NOTE }
          : p;
      return { ...s, takeover: false, pending };
    }
    case 'ABORT':
      return {
        ...s,
        aborted: true,
        question: null,
        pending:
          s.pending && s.pending.phase !== 'released'
            ? { ...s.pending, phase: 'cancelled', reason: 'aborted' }
            : s.pending,
      };
    case 'SKIP_SCENARIO':
      if (featureMode(s)) return s;
      return {
        ...s,
        skipScenario: true,
        question: null,
        pending:
          s.pending && s.pending.phase !== 'released'
            ? { ...s.pending, phase: 'cancelled', reason: 'skipped' }
            : s.pending,
      };
    case 'SCENARIO_START':
      return { ...s, skipScenario: false };
    case 'ASK_HUMAN':
      return settle({ ...s, question: e.questionId });
    case 'ANSWER':
      if (s.question !== e.questionId) return s;
      return settle({ ...s, question: null });
    case 'BRIEFING':
      return { ...s, feature: 'briefing', featureDecision: null, skipFeature: null, takeover: false };
    case 'FEATURE_REVIEW':
      return { ...s, feature: 'review', featureDecision: null, takeover: false, stepCredit: false };
    case 'START_FEATURE':
      if (s.feature !== 'briefing') return s;
      return {
        ...s,
        feature: 'none',
        base: e.afterBriefing,
        featureDecision: { kind: 'start', actor: e.actor },
      };
    case 'SKIP_FEATURE':
      if (s.feature === 'briefing' || s.feature === 'review')
        return { ...s, feature: 'none', featureDecision: { kind: 'skip', reason: e.reason, actor: e.actor } };
      // during testing: stop the current feature
      return {
        ...s,
        skipFeature: { reason: e.reason, actor: e.actor },
        question: null,
        pending:
          s.pending && s.pending.phase !== 'released'
            ? { ...s.pending, phase: 'cancelled', reason: 'skipped' }
            : s.pending,
      };
    case 'RERUN_FEATURE':
      if (s.feature !== 'review') return s;
      return {
        ...s,
        feature: 'none',
        base: e.afterBriefing,
        featureDecision: {
          kind: 'rerun',
          actor: e.actor,
          ...(e.instruction ? { instruction: e.instruction } : {}),
        },
      };
    case 'NEXT_FEATURE':
      if (s.feature !== 'review') return s;
      return { ...s, feature: 'none', featureDecision: { kind: 'next', actor: e.actor } };
    case 'FEATURE_DECISION_CONSUMED':
      return { ...s, featureDecision: null, skipFeature: null };
  }
}
