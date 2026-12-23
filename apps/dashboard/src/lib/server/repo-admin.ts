import { error, type RequestEvent } from '@sveltejs/kit';
import { orchestrator } from './orchestrator.ts';
import { assertSameOrigin } from './guard.ts';
import { repoAccess } from './permissions.ts';

/** Guards repo trust/secret changes: same-origin, signed in, admin or maintainer on the GitHub repo. */
export async function requireRepoAdmin(event: RequestEvent, repoId: string) {
  assertSameOrigin(event);
  const user = event.locals.user;
  if (!user) error(401, 'unauthorized');
  const repo = await orchestrator.repoSettings(repoId).catch(() => error(404, 'Repository not found'));
  const access = await repoAccess(user, repo.fullName, event.locals.accessToken);
  if (!access.admin) error(403, 'Admin or maintain permission on the repository is required');
  return { user, repo };
}
