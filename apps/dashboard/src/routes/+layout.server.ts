import { workspaceContext } from '#lib/server/workspace.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async (event) => {
  event.depends('app:workspaces');
  const ctx = event.locals.user ? await workspaceContext(event) : { workspaces: [], current: null };
  return {
    user: event.locals.user,
    csrfToken: event.locals.csrfToken,
    workspaces: ctx.workspaces,
    currentWorkspace: ctx.current,
  };
};
