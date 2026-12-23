import { json } from '@sveltejs/kit';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/** Save (verify + encrypt) a connection. The orchestrator validates the body and the admin role. */
export const PUT: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const body: unknown = await event.request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'invalid body' }, { status: 400 });
  return json(await tenancy.saveConnection(uid(event), event.params.id, body).catch(rethrow));
};
