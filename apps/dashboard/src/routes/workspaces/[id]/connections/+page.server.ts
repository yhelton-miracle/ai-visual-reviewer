import { roleAtLeast } from '@air/shared';
import { orchestrator, tenancy } from '#lib/server/orchestrator.ts';
import { requireWorkspace } from '#lib/server/workspace.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { uid, workspace } = await requireWorkspace(event, event.params.id);
  const [payload, repos] = await Promise.all([
    tenancy.connections(uid, workspace.id),
    orchestrator.listRepos(),
  ]);
  return {
    ...payload,
    repos: repos
      .filter((r) => r.workspaceId === workspace.id)
      .map((r) => ({ id: r.id, fullName: r.fullName })),
    admin: roleAtLeast(workspace.role, 'admin'),
    member: roleAtLeast(workspace.role, 'member'),
    flash: {
      connected: event.url.searchParams.get('connected'),
      error: event.url.searchParams.get('error'),
    },
  };
};
