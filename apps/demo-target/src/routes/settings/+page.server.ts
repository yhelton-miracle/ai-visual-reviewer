import { fail } from '@sveltejs/kit';
import { getSession } from '#lib/server/store.ts';
import type { Actions } from './$types';

export const actions: Actions = {
  default: async ({ request, locals }) => {
    const f = await request.formData();
    const displayName = String(f.get('displayName') ?? '').trim();
    if (displayName.length < 2) return fail(400, { error: 'Display name must be at least 2 characters' });
    const s = getSession(locals.sessionId);
    s.settings = {
      displayName,
      theme: f.get('theme') === 'dark' ? 'dark' : 'light',
      compact: f.get('compact') === 'on',
    };
    return { saved: true };
  },
};
