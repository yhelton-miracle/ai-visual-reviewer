import { toSlackBlocks } from '@air/shared';
import { IntegrationError } from '../http.ts';
import type { SlackClient } from '../integrations.ts';
import type { DeliverInput, DeliverResult } from './types.ts';

/**
 * Parent summary + one thread reply per feature. Every ts is stored, so a resubmit `chat.update`s the same
 * messages (replies for features added later are posted into the existing thread). Partial progress is kept
 * in `externalData` between retries, so a retry never duplicates what already went out.
 */
export async function deliverSlack(
  client: SlackClient | null,
  d: DeliverInput,
  onProgress?: (data: DeliverResult['externalData']) => Promise<void>,
): Promise<DeliverResult> {
  if (!client) throw new IntegrationError('SLACK_BOT_TOKEN is not configured on the server.', false);
  const cfg = d.cfg.report.slack;
  const out = toSlackBlocks(d.report, {
    threadPerFeature: cfg.threadPerFeature,
    mentionOnChangesRequested: cfg.mentionOnChangesRequested,
  });
  const data = { ...d.previous.externalData, replyTs: { ...(d.previous.externalData.replyTs ?? {}) } };
  let channel = data.channel ?? d.targetRef;
  if (data.parentTs) {
    await client.update(channel, data.parentTs, out.parent);
  } else {
    const r = await client.post(channel, out.parent);
    channel = r.channel;
    data.channel = r.channel;
    data.parentTs = r.ts;
    await onProgress?.(data);
  }
  for (const reply of out.replies) {
    const ts = data.replyTs[reply.featureId];
    if (ts) await client.update(channel, ts, reply.message);
    else {
      const r = await client.post(channel, reply.message, data.parentTs);
      data.replyTs[reply.featureId] = r.ts;
      await onProgress?.(data);
    }
  }
  const url = await client.permalink(channel, data.parentTs);
  return { externalId: data.parentTs, externalUrl: url, externalData: data };
}
