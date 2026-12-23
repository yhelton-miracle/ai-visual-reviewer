import { z } from 'zod';
import { Risk } from './enums.ts';
import { toStructuredOutputSchema } from './jsonschema.ts';

const slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'must be a lowercase slug');

/** A user-facing function delivered by the PR. Feeds the briefing card (§5.23). */
export const PlanFeature = z.object({
  id: slug,
  title: z.string().min(1),
  description: z.string().min(1),
  whatChanged: z.array(z.string()),
  howWeTest: z.string(),
  reviewerChecklist: z.array(z.string().min(1)).min(1).max(8),
  outOfScope: z.array(z.string()).default([]),
  clickupTaskIds: z.array(z.string()).default([]),
  relatedFiles: z.array(z.string()).default([]),
});
export type PlanFeature = z.infer<typeof PlanFeature>;

export const PlanScenario = z.object({
  id: slug,
  featureId: slug,
  title: z.string().min(1),
  rationale: z.string(),
  startPath: z.string().startsWith('/'),
  steps: z.array(z.string().min(1)).min(1),
  expected: z.array(z.string().min(1)).min(1),
  risk: Risk,
  relatedFiles: z.array(z.string()).default([]),
});
export type PlanScenario = z.infer<typeof PlanScenario>;

const PlanBase = z.object({
  summary: z.string(),
  features: z.array(PlanFeature).min(1).max(10),
  scenarios: z.array(PlanScenario).max(20),
});

export const Plan = PlanBase.superRefine((plan, ctx) => {
  const featureIds = new Set<string>();
  plan.features.forEach((f, i) => {
    if (featureIds.has(f.id))
      ctx.addIssue({
        code: 'custom',
        path: ['features', i, 'id'],
        message: `duplicate feature id "${f.id}"`,
      });
    featureIds.add(f.id);
  });
  const scenarioIds = new Set<string>();
  const used = new Set<string>();
  plan.scenarios.forEach((s, i) => {
    if (scenarioIds.has(s.id))
      ctx.addIssue({
        code: 'custom',
        path: ['scenarios', i, 'id'],
        message: `duplicate scenario id "${s.id}"`,
      });
    scenarioIds.add(s.id);
    if (!featureIds.has(s.featureId))
      ctx.addIssue({
        code: 'custom',
        path: ['scenarios', i, 'featureId'],
        message: `unknown feature "${s.featureId}"`,
      });
    used.add(s.featureId);
  });
  plan.features.forEach((f, i) => {
    if (!used.has(f.id))
      ctx.addIssue({ code: 'custom', path: ['features', i], message: `feature "${f.id}" has no scenarios` });
  });
});
export type Plan = z.infer<typeof Plan>;

/** Full JSON schema of a plan (documentation / editors). */
export function planJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(PlanBase, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
}

/**
 * Schema for the planner's structured output (`output_config.format`). Claude Opus 5.5 rejects forced
 * `tool_choice`, so the plan comes back as JSON output instead of a forced `submit_plan` tool call.
 */
export function planOutputSchema(): Record<string, unknown> {
  return toStructuredOutputSchema(z.toJSONSchema(PlanBase, { target: 'draft-2020-12', io: 'output' }));
}

export function scenariosOf(plan: Plan, featureId: string): PlanScenario[] {
  return plan.scenarios.filter((s) => s.featureId === featureId);
}

/** Rough duration estimate for the briefing card, in minutes. */
export function estimateFeatureMinutes(scenarios: Pick<PlanScenario, 'steps'>[]): number {
  const steps = scenarios.reduce((n, s) => n + s.steps.length, 0);
  return Math.max(1, Math.round((steps * 2.5 * 4) / 60)); // ≈4 actions/step at ≈2.5 s each
}
