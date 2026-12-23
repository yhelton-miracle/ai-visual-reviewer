import { fail, redirect } from '@sveltejs/kit';
import { orchestrator, OrchestratorError, tenancy } from '#lib/server/orchestrator.ts';
import { forgetUserId } from '#lib/server/auth.ts';
import { uid } from '#lib/server/workspace.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
  const id = locals.user?.id;
  const [repos, deletion] = await Promise.all([
    orchestrator.listRepos().catch(() => null),
    id ? tenancy.deletionPlan(id).catch(() => null) : Promise.resolve(null),
  ]);
  return { repos, deletion, login: locals.user?.login ?? '' };
};

export const actions: Actions = {
  /** Phase 9.6: delete the account, then end the session so the deleted user is not silently re-created. */
  deleteAccount: async (event) => {
    const id = uid(event);
    const confirm = String((await event.request.formData()).get('confirm') ?? '');
    try {
      await tenancy.deleteAccount(id, confirm);
    } catch (e) {
      if (e instanceof OrchestratorError)
        return fail(e.status, { error: (e.body as { error?: string } | null)?.error ?? e.message });
      throw e;
    }
    forgetUserId(id);
    for (const c of event.cookies.getAll())
      if (/^(__Secure-)?authjs\.session-token(\.\d+)?$/.test(c.name) || c.name === 'air_ws')
        event.cookies.delete(c.name, { path: '/' });
    redirect(303, '/login?deleted=1');
  },
};
