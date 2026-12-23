import { z } from 'zod';
import { ActionView, FeatureView, FeedbackView, RunSummary, ScenarioView } from './domain.ts';
import { ActionDecision, HumanVerdict } from './enums.ts';
import { Plan } from './plan.ts';

export const ReportLog = z.object({
  ts: z.string(),
  kind: z.enum(['console', 'network']),
  level: z.string().optional(),
  text: z.string(),
  url: z.string().optional(),
  status: z.number().nullable().optional(),
});
export type ReportLog = z.infer<typeof ReportLog>;

export const ReportAction = ActionView.extend({
  locator: z.string().nullable(),
  decision: ActionDecision.nullable(),
  decidedBy: z.string().nullable(),
  rejectReason: z.string().nullable(),
  duringTakeover: z.boolean(),
  ok: z.boolean().nullable(),
  error: z.string().nullable(),
  shotBefore: z.string().nullable(),
  shotAfter: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type ReportAction = z.infer<typeof ReportAction>;

export const ReportScenario = ScenarioView.extend({
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  traceUrl: z.string().nullable(),
  videoUrl: z.string().nullable(),
  actions: z.array(ReportAction),
  logs: z.array(ReportLog),
});
export type ReportScenario = z.infer<typeof ReportScenario>;

/** Everything the report page shows (§5.19). Artifact URLs are presigned (1 h). */
export const RunReport = z.object({
  run: RunSummary,
  error: z.string().nullable(),
  prTitle: z.string().nullable(),
  plan: Plan.nullable(),
  features: z.array(FeatureView),
  scenarios: z.array(ReportScenario),
  feedback: z.array(FeedbackView),
  tokensIn: z.number(),
  tokensOut: z.number(),
});
export type RunReport = z.infer<typeof RunReport>;

export const VerdictBody = z.object({
  verdict: HumanVerdict.nullable(),
  note: z.string().max(5000).nullable().optional(),
});
export type VerdictBody = z.infer<typeof VerdictBody>;

export type CheckConclusion = 'success' | 'failure' | 'neutral';

/**
 * §5.20: failure if any human fail (or, without a human verdict, an AI fail/blocked); success once humans
 * passed everything; neutral while AI results await human confirmation. Only the latest attempt counts.
 */
export function checkConclusion(
  scenarios: Pick<ScenarioView, 'planScenarioId' | 'featureId' | 'attempt' | 'aiVerdict' | 'humanVerdict'>[],
): CheckConclusion {
  const latest = latestAttempts(scenarios);
  if (!latest.length) return 'neutral';
  const failed = latest.some(
    (s) => s.humanVerdict === 'fail' || (!s.humanVerdict && s.aiVerdict && s.aiVerdict.verdict !== 'pass'),
  );
  if (failed) return 'failure';
  return latest.every((s) => s.humanVerdict === 'pass') ? 'success' : 'neutral';
}

export function latestAttempts<T extends Pick<ScenarioView, 'planScenarioId' | 'featureId' | 'attempt'>>(
  scenarios: T[],
): T[] {
  const best = new Map<string, T>();
  for (const s of scenarios) {
    const k = `${s.featureId ?? ''}:${s.planScenarioId}`;
    const cur = best.get(k);
    if (!cur || s.attempt > cur.attempt) best.set(k, s);
  }
  return [...best.values()];
}
