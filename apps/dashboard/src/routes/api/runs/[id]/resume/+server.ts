import { error } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  const b = await body(event.request);
  if (typeof b.featureId !== 'string') error(400, 'featureId is required');
  const featureId = b.featureId;
  return relay(() => orchestrator.resume(event.params.id, featureId, user.login));
};
