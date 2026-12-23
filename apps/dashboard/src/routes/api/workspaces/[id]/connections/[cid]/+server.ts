import { json } from '@sveltejs/kit';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const body: unknown = await event.request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'invalid body' }, { status: 400 });
  return json(
    await tenancy.patchConnection(uid(event), event.params.id, event.params.cid, body).catch(rethrow),
  );
};

export const DELETE: RequestHandler = async (event) => {
  assertSameOrigin(event);
  return json(await tenancy.deleteConnection(uid(event), event.params.id, event.params.cid).catch(rethrow));
};
