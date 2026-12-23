import { redirect } from '@sveltejs/kit';
import { sequence, type Handle } from '@sveltejs/kit/hooks';
import { getTextDirection } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { AUTH_BASE, csrf, handleAuthRequest, readSession } from '#lib/server/auth.ts';

const handleAuth: Handle = async ({ event, resolve }) => {
  if (event.url.pathname === AUTH_BASE || event.url.pathname.startsWith(`${AUTH_BASE}/`)) {
    return handleAuthRequest(event.request);
  }
  const user = await readSession(event.request);
  event.locals.user = user
    ? {
        id: user.id,
        provider: user.provider,
        login: user.login,
        name: user.name,
        image: user.image,
        dev: user.dev,
      }
    : null;
  event.locals.accessToken = user?.accessToken;
  event.locals.csrfToken = null;
  // Pages need a CSRF token for the sign-in / sign-out forms.
  const isPage =
    event.request.method === 'GET' && (event.request.headers.get('accept') ?? '').includes('text/html');
  let setCookie: string[] = [];
  if (isPage) {
    const c = await csrf(event.request);
    event.locals.csrfToken = c.token;
    setCookie = c.setCookie;
  }
  const res = await resolve(event);
  for (const c of setCookie) res.headers.append('set-cookie', c);
  return res;
};

const handleParaglide: Handle = ({ event, resolve }) =>
  paraglideMiddleware(event.request, ({ locale }) => {
    // No URL-based locale strategy, so the request passes through unchanged.
    return resolve(event, {
      transformPageChunk: ({ html }) =>
        html.replace('%paraglide.lang%', locale).replace('%paraglide.dir%', getTextDirection(locale)),
    });
  });

const PUBLIC = [/^\/login/, /^\/favicon/, /^\/health$/, /^\/invite\//];

const handleGuard: Handle = async ({ event, resolve }) => {
  if (!event.locals.user && !PUBLIC.some((r) => r.test(event.url.pathname))) {
    if (event.url.pathname.startsWith('/api/')) return new Response('unauthorized', { status: 401 });
    redirect(303, `/login?next=${encodeURIComponent(event.url.pathname + event.url.search)}`);
  }
  return resolve(event);
};

export const handle: Handle = sequence(handleAuth, handleParaglide, handleGuard);
