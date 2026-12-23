import { orchestrator } from '#lib/server/orchestrator.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
  const repos = await orchestrator.listRepos().catch(() => null);
  return { repos };
};
