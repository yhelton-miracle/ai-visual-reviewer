import { toClickupMarkdown } from '@air/shared';
import { IntegrationError } from '../http.ts';
import type { ClickupClient } from '../integrations.ts';
import type { DeliverInput, DeliverResult } from './types.ts';

/** One ClickUp comment on one task (a delivery row per task); resubmits edit the stored comment. */
export async function deliverClickup(
  client: ClickupClient | null,
  d: DeliverInput & { featureIds: string[] },
): Promise<DeliverResult> {
  if (!client) throw new IntegrationError('CLICKUP_API_TOKEN is not configured on the server.', false);
  const text = toClickupMarkdown(d.report, d.featureIds);
  const ws = d.cfg.report.clickup.workspaceId;
  const prev = d.previous.externalData.commentId;
  if (prev) {
    try {
      await client.updateComment(prev, text);
      return { externalId: prev, externalUrl: null, externalData: { commentId: prev } };
    } catch (e) {
      // The comment was deleted in ClickUp: post a new one instead of failing the resubmit.
      if (!(e instanceof IntegrationError) || e.status !== 404) throw e;
    }
  }
  const id = await client.comment(d.targetRef, text, ws);
  return { externalId: id, externalUrl: null, externalData: { commentId: id } };
}
