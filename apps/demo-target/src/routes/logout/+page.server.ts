import { redirect } from '@sveltejs/kit';
import { getSession } from '#lib/server/store.ts';
import type { Actions } from './$types';

export const actions: Actions = {
  default: ({ locals }) => {
    getSession(locals.sessionId).user = null;
    redirect(303, '/login');
  },
};
