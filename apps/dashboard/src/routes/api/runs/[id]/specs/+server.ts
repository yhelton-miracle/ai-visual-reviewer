import { json } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import { relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
  await runAccess(event, event.params.id);
  return json(await orchestrator.specs(event.params.id));
};

/** "Generate regression specs" (Phase 7): reviewers only. */
export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  return relay(() => orchestrator.generateSpecs(event.params.id, user.login), 202);
};
