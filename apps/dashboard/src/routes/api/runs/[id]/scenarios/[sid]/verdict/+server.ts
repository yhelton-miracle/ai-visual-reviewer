import { error, json } from '@sveltejs/kit';
import { VerdictBody } from '@air/shared';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  const body = VerdictBody.safeParse(await event.request.json().catch(() => null));
  if (!body.success) error(400, 'invalid body');
  return json(
    await orchestrator.setVerdict(event.params.id, event.params.sid, { ...body.data, login: user.login }),
  );
};
