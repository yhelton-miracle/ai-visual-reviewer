import { z } from 'zod';

/** Phase 7: progress of "Generate regression specs" for a run (kept in runs.meta.specs). */
export const SpecsStatus = z.enum(['queued', 'generating', 'verifying', 'delivering', 'done', 'failed']);
export type SpecsStatus = z.infer<typeof SpecsStatus>;

export const SpecsState = z.object({
  status: SpecsStatus,
  requestedBy: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  prUrl: z.string().optional(),
  branch: z.string().optional(),
  /** Why no PR was opened (no GitHub App, nothing verified, …). */
  prSkipped: z.string().optional(),
  /** True when the repo had no playwright.config.* and the PR body carries a suggestion. */
  configSuggested: z.boolean().optional(),
  total: z.number().int().optional(),
  verified: z.number().int().optional(),
});
export type SpecsState = z.infer<typeof SpecsState>;

export const GeneratedSpecView = z.object({
  id: z.uuid(),
  scenarioId: z.uuid(),
  planScenarioId: z.string(),
  title: z.string(),
  path: z.string(),
  code: z.string(),
  verified: z.boolean(),
  verifyOutput: z.string().nullable(),
  prUrl: z.string().nullable(),
  createdAt: z.string(),
});
export type GeneratedSpecView = z.infer<typeof GeneratedSpecView>;

export const SpecsView = z.object({
  state: SpecsState.nullable(),
  specs: z.array(GeneratedSpecView),
  /** Scenarios eligible for generation right now (human-approved passes). */
  eligible: z.number().int(),
});
export type SpecsView = z.infer<typeof SpecsView>;

interface SpecCandidate {
  planScenarioId: string;
  attempt: number;
  status: string;
  humanVerdict: string | null;
  featureId: string | null;
}

/**
 * Scenarios that become regression specs: the latest attempt of each plan scenario, approved by a human —
 * an explicit `pass` verdict, or an AI pass inside a feature the reviewer accepted (guided review).
 * An explicit `fail` always wins.
 */
export function eligibleForSpecs<T extends SpecCandidate>(
  scenarios: T[],
  featureOutcome: Map<string, string | null>,
): T[] {
  const latest = new Map<string, T>();
  for (const s of scenarios) {
    const prev = latest.get(s.planScenarioId);
    if (!prev || s.attempt > prev.attempt) latest.set(s.planScenarioId, s);
  }
  return [...latest.values()].filter(
    (s) =>
      s.humanVerdict === 'pass' ||
      (s.humanVerdict === null &&
        s.status === 'passed' &&
        s.featureId !== null &&
        featureOutcome.get(s.featureId) === 'accepted'),
  );
}
