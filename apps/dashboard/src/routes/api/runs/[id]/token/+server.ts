import { error } from '@sveltejs/kit';
import { PUBLIC_ORCHESTRATOR_WS_URL } from '$app/env/public';
import { orchestrator, OrchestratorError } from '#lib/server/orchestrator.ts';
import { repoRole } from '#lib/server/permissions.ts';
import type { RequestHandler } from './$types';

/** Short-lived viewer token for the run's WebSocket (refreshed by the run store on every (re)connect). */
export const POST: RequestHandler = async ({ params, locals }) => {
  const user = locals.user;
  if (!user) error(401, 'unauthorized');
  try {
    const { run } = await orchestrator.getRun(params.id);
    const role = await repoRole(user, run.repo, locals.accessToken);
    if (!role) error(403, 'forbidden');
    const { token } = await orchestrator.viewerToken(run.id, user.login, role);
    return Response.json({ token, role, wsUrl: PUBLIC_ORCHESTRATOR_WS_URL });
  } catch (e) {
    if (e instanceof OrchestratorError) error(e.status === 404 ? 404 : 502, e.message);
    throw e;
  }
};
