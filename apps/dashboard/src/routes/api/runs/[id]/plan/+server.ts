import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { orchestrator, OrchestratorError } from '#lib/server/orchestrator.ts';
import { assertSameOrigin, runAccess } from '#lib/server/guard.ts';
import type { RequestHandler } from './$types';

const Body = z.object({ plan: z.unknown(), approve: z.boolean().default(false) });

/** Save a human plan version, optionally approving it (→ queued, execute_run enqueued). Reviewers only. */
export const PUT: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const { user } = await runAccess(event, event.params.id, 'reviewer');
  const body = Body.safeParse(await event.request.json().catch(() => null));
  if (!body.success) error(400, 'invalid body');
  try {
    return json(await orchestrator.putPlan(event.params.id, { ...body.data, login: user.login }));
  } catch (e) {
    if (e instanceof OrchestratorError) return json(e.body ?? { error: e.message }, { status: e.status });
    throw e;
  }
};
