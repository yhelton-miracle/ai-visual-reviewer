import { error, type RequestEvent } from '@sveltejs/kit';
import type { ViewerRole } from '@air/shared';
import { orchestrator, OrchestratorError, tenancy } from './orchestrator.ts';
import { repoRole } from './permissions.ts';

/**
 * JSON mutations come from our own pages only. Browsers always send Origin on cross-origin POST/PUT, and a
 * JSON content type forces a CORS preflight the dashboard never answers; checking Origin closes the rest.
 */
export function assertSameOrigin(event: RequestEvent) {
  const origin = event.request.headers.get('origin');
  if (origin && origin !== event.url.origin) error(403, 'cross-origin request');
}

/** Loads the run and the caller's role on its repo; 403 below `need`. */
export async function runAccess(event: RequestEvent, id: string, need: ViewerRole = 'viewer') {
  const user = event.locals.user;
  if (!user) error(401, 'unauthorized');
  try {
    const { run, meta, review, error: runError } = await orchestrator.getRun(id);
    // Workspace repos: the workspace role decides. Legacy repos (no workspace): GitHub permission.
    const access = user.id ? await tenancy.runAccess(user.id, id).catch(() => null) : null;
    const role =
      access && !access.legacy ? access.role : await repoRole(user, run.repo, event.locals.accessToken);
    if (!role || (need === 'reviewer' && role !== 'reviewer'))
      error(403, 'You do not have access to this run.');
    return { run, meta, review: review ?? {}, runError, role, user };
  } catch (e) {
    if (e instanceof OrchestratorError)
      error(e.status === 404 ? 404 : 502, e.status === 404 ? 'Run not found' : e.message);
    throw e;
  }
}
