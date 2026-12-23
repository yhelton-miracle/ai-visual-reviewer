import { json } from '@sveltejs/kit';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { OrchestratorError, tenancy } from '#lib/server/orchestrator.ts';
import { uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/** Starts a run; orchestrator refusals (no AI, no preview, unsafe URL) come back with their `code`. */
export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const body: unknown = await event.request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'invalid body' }, { status: 400 });
  try {
    return json(await tenancy.startRun(uid(event), body), { status: 201 });
  } catch (e) {
    if (e instanceof OrchestratorError) return json(e.body ?? { error: e.message }, { status: e.status });
    throw e;
  }
};
