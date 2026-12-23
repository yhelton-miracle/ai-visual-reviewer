import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
  await runAccess(event, event.params.id);
  return relay(() => orchestrator.listFeedback(event.params.id));
};

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  const b = await body(event.request);
  return relay(() => orchestrator.createFeedback(event.params.id, { ...b, login: user.login }), 201);
};
