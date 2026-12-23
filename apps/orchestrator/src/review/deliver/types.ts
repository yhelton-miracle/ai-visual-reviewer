import type { DeliveryExternal, RepoRow, RunRow } from '@air/db';
import type { AiReviewConfig, ReviewReport } from '@air/shared';

export interface DeliverInput {
  report: ReviewReport;
  run: RunRow;
  repo: RepoRow;
  cfg: AiReviewConfig;
  targetRef: string;
  /** From the previous submission's delivery to the same target: what to edit instead of re-posting. */
  previous: { externalId: string | null; externalData: DeliveryExternal };
}

export interface DeliverResult {
  externalId: string | null;
  externalUrl: string | null;
  externalData: DeliveryExternal;
}
