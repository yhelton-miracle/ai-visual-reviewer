import { roleAtLeast } from '@air/shared';
import { tenancy } from '#lib/server/orchestrator.ts';
import { requireWorkspace } from '#lib/server/workspace.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  event.depends('app:repos');
  const { uid, workspace } = await requireWorkspace(event, event.params.id);
  const r = await tenancy.repos(uid, workspace.id);
  return {
    repos: r.repos,
    githubApp: r.githubApp,
    admin: roleAtLeast(workspace.role, 'admin'),
    member: roleAtLeast(workspace.role, 'member'),
    githubSignIn: !!event.locals.accessToken,
  };
};
