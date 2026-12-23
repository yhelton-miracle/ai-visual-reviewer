import { error } from '@sveltejs/kit';
import { externalRedirect } from '#lib/server/http.ts';
import { orchestrator, OrchestratorError } from '#lib/server/orchestrator.ts';
import { runAccess } from '#lib/server/guard.ts';
import type { RequestHandler } from './$types';

/**
 * Stable, auth-protected screenshot link used in delivered messages (§5.24): the reader signs in to the
 * dashboard, then gets a short-lived storage URL. Raw presigned URLs never leave the dashboard.
 */
export const GET: RequestHandler = async (event) => {
  await runAccess(event, event.params.id);
  let url: string;
  try {
    ({ url } = await orchestrator.feedbackScreenshot(event.params.id, event.params.fid));
  } catch (e) {
    if (e instanceof OrchestratorError && e.status === 404) error(404, 'No screenshot');
    throw e;
  }
  return externalRedirect(302, url);
};
