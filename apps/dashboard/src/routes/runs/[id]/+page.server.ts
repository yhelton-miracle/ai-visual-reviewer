import { error } from '@sveltejs/kit';
import { orchestrator, OrchestratorError } from '#lib/server/orchestrator.ts';
import { repoRole } from '#lib/server/permissions.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
  try {
    const { run, error: runError } = await orchestrator.getRun(params.id);
    const role = await repoRole(locals.user!, run.repo, locals.accessToken);
    if (!role) error(403, 'You do not have access to this repository.');
    return { run, runError, role };
  } catch (e) {
    if (e instanceof OrchestratorError)
      error(e.status === 404 ? 404 : 502, e.status === 404 ? 'Run not found' : e.message);
    throw e;
  }
};
