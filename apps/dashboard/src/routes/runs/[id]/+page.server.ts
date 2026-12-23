import { orchestrator } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { run, runError, role, review } = await runAccess(event, event.params.id);
  // Feedback written so far (the WebSocket only carries changes).
  const feedback = await orchestrator.listFeedback(run.id).catch(() => []);
  return { run, runError, role, review, feedback };
};
