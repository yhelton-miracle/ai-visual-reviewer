import type { Handle } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import { getSession } from '#lib/server/store.ts';

const PUBLIC = ['/login'];

export const handle: Handle = async ({ event, resolve }) => {
  let sid = event.cookies.get('sid');
  if (!sid) {
    sid = crypto.randomUUID();
    event.cookies.set('sid', sid, { path: '/', httpOnly: true, sameSite: 'lax', secure: false });
  }
  const session = getSession(sid);
  // `?bug=1` turns on the intentional bug for the rest of the session; `?bug=0` turns it off.
  const bugParam = event.url.searchParams.get('bug');
  if (bugParam === '1') session.bug = true;
  if (bugParam === '0') session.bug = false;

  event.locals.sessionId = sid;
  event.locals.user = session.user;
  event.locals.bug = session.bug;

  if (!session.user && !PUBLIC.includes(event.url.pathname) && !event.url.pathname.startsWith('/_app')) {
    redirect(303, `/login?next=${encodeURIComponent(event.url.pathname)}`);
  }
  return resolve(event);
};
