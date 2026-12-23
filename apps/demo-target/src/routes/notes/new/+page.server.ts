import { fail, redirect } from '@sveltejs/kit';
import { getSession, newId } from '#lib/server/store.ts';
import type { Actions } from './$types';

export const actions: Actions = {
  default: async ({ request, locals }) => {
    const f = await request.formData();
    const title = String(f.get('title') ?? '').trim();
    const body = String(f.get('body') ?? '');
    if (!title) return fail(400, { title, body, error: 'Title is required' });
    const s = getSession(locals.sessionId);
    // Intentional bug (?bug=1): the title is silently dropped on save.
    s.notes.push({
      id: newId(),
      title: locals.bug ? '' : title,
      body,
      pinned: f.get('pinned') === 'on',
      updatedAt: Date.now(),
    });
    redirect(303, '/notes?flash=created');
  },
};
