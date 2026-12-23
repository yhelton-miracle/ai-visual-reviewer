import { roleAtLeast } from '@air/shared';
import { tenancy } from '#lib/server/orchestrator.ts';
import { uid, workspaceContext } from '#lib/server/workspace.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const id = uid(event);
  const ctx = await workspaceContext(event);
  const usable = ctx.workspaces.filter((w) => roleAtLeast(w.role, 'member'));
  const lists = await Promise.all(
    usable.map(async (w) =>
      (await tenancy.repos(id, w.id).catch(() => ({ repos: [] }))).repos.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        private: r.private,
        access: r.access,
        workspaceId: w.id,
        workspaceName: w.name,
        current: w.id === ctx.current?.id,
      })),
    ),
  );
  const repos = lists
    .flat()
    .sort((a, b) => Number(b.current) - Number(a.current) || a.fullName.localeCompare(b.fullName));
  const sp = event.url.searchParams;
  const pr = Number(sp.get('pr'));
  return {
    repos,
    initial: {
      repoId: repos.some((r) => r.id === sp.get('repo')) ? sp.get('repo') : null,
      pr: Number.isInteger(pr) && pr > 0 ? pr : null,
      branch: sp.get('branch'),
    },
    currentWorkspaceId: ctx.current?.id ?? null,
  };
};
