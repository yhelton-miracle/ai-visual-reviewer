import { ORCHESTRATOR_URL } from '$app/env/private';
import { orchestrator, type RunListItem } from '#lib/server/orchestrator.ts';
import { repoRole } from '#lib/server/permissions.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
  depends('app:runs');
  const user = locals.user!;
  let runs: RunListItem[];
  try {
    runs = await orchestrator.listRuns();
  } catch {
    return { runs: [] as RunListItem[], unreachable: ORCHESTRATOR_URL };
  }
  const roles = new Map<string, Awaited<ReturnType<typeof repoRole>>>();
  for (const repo of new Set(runs.map((r) => r.repo)))
    roles.set(repo, await repoRole(user, repo, locals.accessToken));
  return { runs: runs.filter((r) => roles.get(r.repo)), unreachable: null };
};
