import { roleAtLeast } from '@air/shared';
import { tenancy } from '#lib/server/orchestrator.ts';
import { requireWorkspace, rethrow } from '#lib/server/workspace.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { uid, workspace } = await requireWorkspace(event, event.params.id);
  const r = await tenancy.pulls(uid, workspace.id, event.params.repoId).catch(rethrow);
  return { ...r, member: roleAtLeast(workspace.role, 'member') };
};
