import { json } from '@sveltejs/kit';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async (event) => {
  assertSameOrigin(event);
  return json(await tenancy.removeRepo(uid(event), event.params.id, event.params.repoId).catch(rethrow));
};
