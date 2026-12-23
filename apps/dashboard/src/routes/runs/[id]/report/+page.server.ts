import { orchestrator } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { role } = await runAccess(event, event.params.id);
  const [report, specs] = await Promise.all([
    orchestrator.getReport(event.params.id),
    orchestrator.specs(event.params.id).catch(() => null),
  ]);
  return { report, role, specs };
};
