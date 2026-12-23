import { orchestrator } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { role, user } = await runAccess(event, event.params.id);
  const [report, review] = await Promise.all([
    orchestrator.getReport(event.params.id),
    orchestrator.reviewState(event.params.id),
  ]);
  return { report, review, role, login: user.login };
};
