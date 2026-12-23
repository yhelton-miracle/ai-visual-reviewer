import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id);
  const b = await body(event.request);
  return relay(() =>
    orchestrator.preview(event.params.id, { overallComment: b.overallComment ?? null, login: user.login }),
  );
};
