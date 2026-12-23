import { getSession } from '#lib/server/store.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url }) => {
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const notes = getSession(locals.sessionId)
    .notes.filter((n) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q))
    .toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  return { notes, q, flash: url.searchParams.get('flash') };
};
