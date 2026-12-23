import { z } from 'zod';
import {
  ChecklistState,
  FeatureOutcome,
  FeatureStatus,
  FeedbackKind,
  FeedbackSource,
  Severity,
} from '../enums.ts';

/**
 * The immutable snapshot stored in `submissions.payload` and rendered to every destination (§5.24).
 * Links point at the dashboard (behind auth), never at raw presigned URLs.
 */
export const ReviewItem = z.object({
  id: z.string(),
  kind: FeedbackKind,
  severity: Severity,
  body: z.string(),
  checklistItem: z.string().nullable(),
  /** Dashboard link to the attached screenshot, if any. */
  screenshotUrl: z.string().nullable(),
  source: FeedbackSource,
  author: z.string(),
});
export type ReviewItem = z.infer<typeof ReviewItem>;

export const ReviewFeature = z.object({
  id: z.string(),
  title: z.string(),
  status: FeatureStatus,
  outcome: FeatureOutcome,
  attempts: z.number(),
  checklist: z.array(z.object({ item: z.string(), state: ChecklistState })),
  clickupTaskIds: z.array(z.string()),
  skipReason: z.string().nullable(),
  items: z.array(ReviewItem),
  evidenceUrl: z.string(),
});
export type ReviewFeature = z.infer<typeof ReviewFeature>;

export const ReviewResult = z.enum(['approved', 'changes_requested', 'not_tested']);
export type ReviewResult = z.infer<typeof ReviewResult>;

export const ReviewReport = z.object({
  version: z.number(),
  run: z.object({
    id: z.string(),
    repo: z.string(),
    branch: z.string(),
    headSha: z.string(),
    prNumber: z.number().nullable(),
    prTitle: z.string().nullable(),
    prUrl: z.string().nullable(),
  }),
  reviewer: z.string(),
  submittedAt: z.string(),
  overallComment: z.string().nullable(),
  result: ReviewResult,
  reviewUrl: z.string(),
  features: z.array(ReviewFeature),
  /** Accepted feedback not tied to a feature. */
  general: z.array(ReviewItem).default([]),
});
export type ReviewReport = z.infer<typeof ReviewReport>;

/** changes requested if any feature asks for changes; approved if every tested feature is accepted. */
export function reviewResult(features: Pick<ReviewFeature, 'outcome'>[]): ReviewResult {
  if (features.some((f) => f.outcome === 'changes_requested')) return 'changes_requested';
  if (features.some((f) => f.outcome === 'accepted')) return 'approved';
  return 'not_tested';
}

export const KIND_LABEL: Record<FeedbackKind, string> = {
  not_implemented: 'Not implemented',
  insufficient: 'Insufficient',
  bug: 'Bug',
  ux: 'UI/UX',
  question: 'Question',
  other: 'Other',
};
export const SEVERITY_LABEL: Record<Severity, string> = {
  blocker: 'Blocker',
  major: 'Major',
  minor: 'Minor',
};
export const OUTCOME_ICON: Record<FeatureOutcome, string> = {
  accepted: '✅',
  changes_requested: '🔧',
  not_tested: '⏭️',
};
export const OUTCOME_LABEL: Record<FeatureOutcome, string> = {
  accepted: 'Accepted',
  changes_requested: 'Changes requested',
  not_tested: 'Not tested',
};
export const RESULT_LABEL: Record<ReviewResult, string> = {
  approved: '✅ Approved',
  changes_requested: '🔧 Changes requested',
  not_tested: '⏭️ Nothing tested',
};

export function checklistSummary(c: ReviewFeature['checklist']): string {
  const n = (s: string) => c.filter((x) => x.state === s).length;
  const parts = [`${n('confirmed')}/${c.length} confirmed`];
  if (n('not_confirmed')) parts.push(`${n('not_confirmed')} not confirmed`);
  if (n('na')) parts.push(`${n('na')} n/a`);
  return parts.join(', ');
}

/** Default severity for a kind (§5.22). */
