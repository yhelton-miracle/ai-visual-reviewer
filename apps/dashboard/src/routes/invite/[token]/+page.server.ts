import { fail, redirect } from '@sveltejs/kit';
import { OrchestratorError, tenancy } from '#lib/server/orchestrator.ts';
import { setCurrentWorkspace, uid } from '#lib/server/workspace.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
  const info = await tenancy.inviteInfo(params.token).catch(() => null);
  return { info, signedIn: !!locals.user };
};

export const actions: Actions = {
  default: async (event) => {
    if (!event.locals.user) redirect(303, `/login?next=${encodeURIComponent(event.url.pathname)}`);
    try {
      const r = await tenancy.acceptInvite(uid(event), event.params.token);
      setCurrentWorkspace(event, r.workspaceId);
    } catch (e) {
      if (e instanceof OrchestratorError)
        return fail(e.status, { error: (e.body as { error?: string } | null)?.error ?? e.message });
      throw e;
    }
    redirect(303, '/');
  },
};
