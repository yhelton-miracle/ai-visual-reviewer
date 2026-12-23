import { error } from '@sveltejs/kit';
import { orchestrator } from '#lib/server/orchestrator.ts';
import { assertSameOrigin } from '#lib/server/guard.ts';
import { repoRole } from '#lib/server/permissions.ts';
import { relay } from '#lib/server/relay.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
  assertSameOrigin(event);
  const user = event.locals.user;
  if (!user) error(401, 'unauthorized');
  const repo = await orchestrator
    .repoSettings(event.params.repoId)
    .catch(() => error(404, 'Repository not found'));
  if ((await repoRole(user, repo.fullName, event.locals.accessToken)) !== 'reviewer')
    error(403, 'Write access required');
  return relay(() => orchestrator.testIntegrations(event.params.repoId));
};
