import { error, type RequestEvent } from '@sveltejs/kit';
import { roleAtLeast, type WorkspaceRole } from '@air/shared';
import { OrchestratorError, tenancy, type Workspace } from './orchestrator.ts';

export const WS_COOKIE = 'air_ws';

/** The signed-in user's orchestrator id; 503 when identity could not be resolved. */
export function uid(event: RequestEvent): string {
  const id = event.locals.user?.id;
  if (!event.locals.user) error(401, 'unauthorized');
  if (!id) error(503, 'Account service unavailable. Try again in a moment.');
  return id;
}

/** All workspaces of the user plus the current one (cookie, else the personal workspace). */
export async function workspaceContext(
  event: RequestEvent,
): Promise<{ workspaces: Workspace[]; current: Workspace | null }> {
  const id = event.locals.user?.id;
  if (!id) return { workspaces: [], current: null };
  const me = await tenancy.me(id).catch(() => null);
  if (!me) return { workspaces: [], current: null };
  const wanted = event.cookies.get(WS_COOKIE);
  const current =
    me.workspaces.find((w) => w.id === wanted) ??
    me.workspaces.find((w) => w.personal) ??
    me.workspaces[0] ??
    null;
  return { workspaces: me.workspaces, current };
}

export function setCurrentWorkspace(event: RequestEvent, id: string) {
  event.cookies.set(WS_COOKIE, id, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 365 * 24 * 3600 });
}

/** Loads one workspace and requires at least `need`. */
export async function requireWorkspace(
  event: RequestEvent,
  workspaceId: string,
  need: WorkspaceRole = 'viewer',
) {
  const id = uid(event);
  try {
    const w = await tenancy.workspace(id, workspaceId);
    if (!roleAtLeast(w.role, need)) error(403, `This needs the ${need} role in “${w.name}”.`);
    return { uid: id, workspace: w };
  } catch (e) {
    if (e instanceof OrchestratorError)
      error(e.status === 404 ? 404 : e.status, e.status === 404 ? 'Workspace not found' : e.message);
    throw e;
  }
}

/** Maps orchestrator errors to SvelteKit errors with their message. */
export function rethrow(e: unknown): never {
  if (e instanceof OrchestratorError) {
    const body = e.body as { error?: string } | null;
    error(e.status >= 400 && e.status < 600 ? e.status : 502, body?.error ?? e.message);
  }
  throw e;
}
