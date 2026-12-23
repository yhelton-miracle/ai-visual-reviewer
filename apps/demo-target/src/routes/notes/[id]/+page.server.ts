import { error, fail, redirect } from '@sveltejs/kit';
import { getSession } from '#lib/server/store.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, params }) => {
  const note = getSession(locals.sessionId).notes.find((n) => n.id === params.id);
  if (!note) error(404, 'Note not found');
  return { note };
};

export const actions: Actions = {
  save: async ({ request, locals, params }) => {
    const f = await request.formData();
    const s = getSession(locals.sessionId);
    const note = s.notes.find((n) => n.id === params.id);
    if (!note) error(404, 'Note not found');
    const title = String(f.get('title') ?? '').trim();
    if (!title) return fail(400, { error: 'Title is required' });
    note.title = locals.bug ? '' : title;
    note.body = String(f.get('body') ?? '');
    note.pinned = f.get('pinned') === 'on';
    note.updatedAt = Date.now();
    redirect(303, '/notes?flash=saved');
  },
  delete: ({ locals, params }) => {
    const s = getSession(locals.sessionId);
    s.notes = s.notes.filter((n) => n.id !== params.id);
    redirect(303, '/notes?flash=deleted');
  },
};
