import { json } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  return json(await orchestrator.acceptAiPassed(event.params.id, user.login));
};
