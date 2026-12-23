import { z } from 'zod';
import {
  ActionDecision,
  AiVerdictKind,
  ChecklistState,
  DeliveryStatus,
  DeliveryTarget,
  FeatureOutcome,
  FeatureStatus,
  FeedbackKind,
  FeedbackSource,
  FeedbackState,
  HumanVerdict,
  Risk,
  RunStatus,
  ScenarioStatus,
  Severity,
} from './enums.ts';

export const CheckResult = z.object({
  kind: z.string(),
  expected: z.string(),
  actual: z.string(),
  pass: z.boolean(),
  actionId: z.string().optional(),
});
export type CheckResult = z.infer<typeof CheckResult>;

/** Stored in scenarios.ai_verdict. */
export const AiVerdict = z.object({
  verdict: AiVerdictKind,
  summary: z.string(),
  observations: z.array(z.string()).default([]),
  checks: z.array(CheckResult).default([]),
});
export type AiVerdict = z.infer<typeof AiVerdict>;

export const ChecklistItem = z.object({ item: z.string(), state: ChecklistState });
export type ChecklistItem = z.infer<typeof ChecklistItem>;
export const Checklist = z.array(ChecklistItem);

export const ScenarioView = z.object({
  id: z.string(),
  featureId: z.string().nullable(),
  planScenarioId: z.string(),
  attempt: z.int(),
  ord: z.int(),
  title: z.string(),
  status: ScenarioStatus,
  aiVerdict: AiVerdict.nullable(),
  humanVerdict: HumanVerdict.nullable(),
  humanNote: z.string().nullable(),
});
export type ScenarioView = z.infer<typeof ScenarioView>;

export const FeatureView = z.object({
  id: z.string(),
  planFeatureId: z.string(),
  ord: z.int(),
  title: z.string(),
  status: FeatureStatus,
  attempts: z.int(),
  outcome: FeatureOutcome.nullable(),
  checklist: Checklist,
  clickupTaskIds: z.array(z.string()),
  skipReason: z.string().nullable(),
});
export type FeatureView = z.infer<typeof FeatureView>;

export const ActionView = z.object({
  id: z.string(),
  scenarioId: z.string(),
  seq: z.int(),
  tool: z.string(),
  args: z.unknown(),
  reason: z.string(),
  risk: Risk,
  targetLabel: z.string().nullable(),
  requiresApproval: z.boolean(),
});
export type ActionView = z.infer<typeof ActionView>;

export const FeedbackView = z.object({
  id: z.string(),
  runId: z.string(),
  featureId: z.string().nullable(),
  scenarioId: z.string().nullable(),
  actionId: z.string().nullable(),
  attempt: z.int().nullable(),
  kind: FeedbackKind,
  severity: Severity,
  body: z.string(),
  checklistItem: z.string().nullable(),
  screenshotKey: z.string().nullable(),
  videoTsMs: z.int().nullable(),
  source: FeedbackSource,
  state: FeedbackState,
  author: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FeedbackView = z.infer<typeof FeedbackView>;

export const FeedbackCreate = z.object({
  featureId: z.string().uuid().nullable().optional(),
  scenarioId: z.string().uuid().nullable().optional(),
  actionId: z.string().uuid().nullable().optional(),
  attempt: z.int().nullable().optional(),
  kind: FeedbackKind,
  severity: Severity.optional(),
  body: z.string().min(1).max(10_000),
  checklistItem: z.string().nullable().optional(),
  /** base64 JPEG (no data: prefix), uploaded by the orchestrator */
  screenshotJpegBase64: z.string().max(4_000_000).optional(),
  videoTsMs: z.int().nullable().optional(),
});
export type FeedbackCreate = z.infer<typeof FeedbackCreate>;

export const FeedbackPatch = z.object({
  kind: FeedbackKind.optional(),
  severity: Severity.optional(),
  body: z.string().min(1).max(10_000).optional(),
  state: FeedbackState.optional(),
  removeScreenshot: z.boolean().optional(),
});
export type FeedbackPatch = z.infer<typeof FeedbackPatch>;

export const FeaturePatch = z.object({
  outcome: FeatureOutcome.nullable().optional(),
  checklist: Checklist.optional(),
  clickupTaskIds: z.array(z.string()).optional(),
});
export type FeaturePatch = z.infer<typeof FeaturePatch>;

export const DeliveryView = z.object({
  id: z.string(),
  submissionId: z.string(),
  target: DeliveryTarget,
  targetRef: z.string(),
  status: DeliveryStatus,
  externalUrl: z.string().nullable(),
  attempts: z.int(),
  lastError: z.string().nullable(),
  updatedAt: z.string(),
});
export type DeliveryView = z.infer<typeof DeliveryView>;

export const RunSummary = z.object({
  id: z.string(),
  repo: z.string(),
  branch: z.string(),
  headSha: z.string(),
  prNumber: z.int().nullable(),
  previewUrl: z.string().nullable(),
  status: RunStatus,
  costUsd: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** Phase 9: tenancy + list display. Optional so older payloads still parse. */
  repoId: z.string().optional(),
  workspaceId: z.string().nullable().optional(),
  trigger: z.string().optional(),
  prTitle: z.string().nullable().optional(),
  createdBy: z.string().nullable().optional(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const ActionDecisionSchema = ActionDecision;
