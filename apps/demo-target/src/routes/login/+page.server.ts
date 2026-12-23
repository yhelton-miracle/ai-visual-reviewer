import { fail, redirect } from '@sveltejs/kit';
import { DEMO_USER, getSession } from '#lib/server/store.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => {
  if (locals.user) redirect(303, '/notes');
};

export const actions: Actions = {
  default: async ({ request, locals, url }) => {
    const f = await request.formData();
    const email = String(f.get('email') ?? '').trim();
    const password = String(f.get('password') ?? '');
    if (email !== DEMO_USER.email || password !== DEMO_USER.password) {
      return fail(400, { email, error: 'Invalid email or password' });
    }
    getSession(locals.sessionId).user = { email };
    const next = url.searchParams.get('next');
    redirect(303, next && next.startsWith('/') && !next.startsWith('//') ? next : '/notes');
  },
};
