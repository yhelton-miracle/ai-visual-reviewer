import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  const b = await body(event.request);
  return relay(() =>
    orchestrator.patchFeedback(event.params.id, event.params.fid, { ...b, login: user.login }),
  );
};

export const DELETE: RequestHandler = async (event) => {
  assertSameOrigin(event);
  await runAccess(event, event.params.id, 'reviewer');
  return relay(() => orchestrator.deleteFeedback(event.params.id, event.params.fid));
};
