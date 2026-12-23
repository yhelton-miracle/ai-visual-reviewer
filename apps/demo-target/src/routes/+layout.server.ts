import { getSession } from '#lib/server/store.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => {
  const s = getSession(locals.sessionId);
  return { user: locals.user, bug: locals.bug, settings: s.settings };
};
