import { error } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { requireRepoAdmin } from '#lib/server/repo-admin.ts';
import { body, relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

/** Write-only: the value goes to the orchestrator (encrypted at rest) and is never read back. Admins only. */
export const PUT: RequestHandler = async (event) => {
  const { user } = await requireRepoAdmin(event, event.params.repoId);
  const b = await body(event.request);
  if (typeof b.value !== 'string' || !b.value) error(400, 'value is required');
  const value = b.value;
  return relay(() => orchestrator.setSecret(event.params.repoId, event.params.name, value, user.login));
};

export const DELETE: RequestHandler = async (event) => {
  await requireRepoAdmin(event, event.params.repoId);
  return relay(() => orchestrator.deleteSecret(event.params.repoId, event.params.name));
};
