import { z } from 'zod';
import { DeliveryView, FeedbackView } from '../domain.ts';
import { DeliveryTarget } from '../enums.ts';

/** What each destination will resolve to (shown in the destinations panel before submitting). */
export const ClickupTaskInfo = z.object({
  id: z.string(),
  ok: z.boolean(),
  name: z.string().nullable(),
  status: z.string().nullable(),
  url: z.string().nullable(),
  error: z.string().nullable(),
  /** Features mapped to this task (empty = all features). */
  featureIds: z.array(z.string()),
});
export type ClickupTaskInfo = z.infer<typeof ClickupTaskInfo>;

export const DestinationState = z.object({
  target: DeliveryTarget,
  /** Enabled in .ai-review.yml and credentials present. */
  available: z.boolean(),
  /** Default toggle state. */
  enabled: z.boolean(),
  label: z.string(),
  warnings: z.array(z.string()),
});
export type DestinationState = z.infer<typeof DestinationState>;

export const Destinations = z.object({
  github: DestinationState,
  clickup: DestinationState.extend({ tasks: z.array(ClickupTaskInfo) }),
  slack: DestinationState.extend({ channelId: z.string().nullable() }),
});
export type Destinations = z.infer<typeof Destinations>;

export const DestinationToggles = z.object({
  github: z.boolean().default(true),
  clickup: z.boolean().default(true),
  slack: z.boolean().default(true),
});
export type DestinationToggles = z.infer<typeof DestinationToggles>;

export const SubmitBody = z.object({
  overallComment: z.string().max(10_000).nullable().optional(),
  destinations: DestinationToggles.prefault({}),
});
export type SubmitBody = z.infer<typeof SubmitBody>;

export const SubmissionView = z.object({
  id: z.string(),
  version: z.int(),
  submittedBy: z.string(),
  submittedAt: z.string(),
  overallComment: z.string().nullable(),
});
export type SubmissionView = z.infer<typeof SubmissionView>;

export const ReviewState = z.object({
  submission: SubmissionView.nullable(),
  deliveries: z.array(DeliveryView),
  feedback: z.array(FeedbackView),
});
export type ReviewState = z.infer<typeof ReviewState>;

/** A reason the review can't be submitted yet; `featureId` points the UI at the offending section. */
export const SubmitIssue = z.object({
  code: z.string(),
  message: z.string(),
  featureId: z.string().nullable(),
});
export type SubmitIssue = z.infer<typeof SubmitIssue>;

export const ReviewPreview = z.object({
  github: z.string(),
  slack: z.object({ parent: z.unknown(), replies: z.array(z.unknown()) }),
  clickup: z.array(z.object({ taskId: z.string(), body: z.string() })),
  issues: z.array(SubmitIssue),
});
export type ReviewPreview = z.infer<typeof ReviewPreview>;
