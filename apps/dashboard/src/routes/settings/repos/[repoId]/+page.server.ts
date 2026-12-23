import { error } from '@sveltejs/kit';
import { orchestrator, OrchestratorError } from '#lib/server/orchestrator.ts';
import { repoAccess } from '#lib/server/permissions.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
  try {
    const repo = await orchestrator.repoSettings(params.repoId);
    const { role, admin } = await repoAccess(locals.user!, repo.fullName, locals.accessToken);
    if (!role) error(403, 'You do not have access to this repository.');
    return { repo, role, admin };
  } catch (e) {
    if (e instanceof OrchestratorError)
      error(e.status === 404 ? 404 : 502, e.status === 404 ? 'Repository not found' : e.message);
    throw e;
  }
};
