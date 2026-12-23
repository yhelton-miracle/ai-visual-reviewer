import { error } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { requireRepoAdmin } from '#lib/server/repo-admin.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

/** Mark a repository trusted (its `auth.setupScript` may run in workers) or untrusted. Admins only. */
export const PATCH: RequestHandler = async (event) => {
  const { user } = await requireRepoAdmin(event, event.params.repoId);
  const b = await body(event.request);
  if (typeof b.trusted !== 'boolean') error(400, 'trusted must be a boolean');
  const trusted = b.trusted;
  return relay(() => orchestrator.setTrusted(event.params.repoId, trusted, user.login));
};
