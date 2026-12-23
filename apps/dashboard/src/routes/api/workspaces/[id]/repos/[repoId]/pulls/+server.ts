import { json } from '@sveltejs/kit';
import { tenancy } from '#lib/server/orchestrator.ts';
import { rethrow, uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) =>
  json(await tenancy.pulls(uid(event), event.params.id, event.params.repoId).catch(rethrow));
