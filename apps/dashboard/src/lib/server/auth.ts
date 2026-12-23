// Auth.js (via @auth/core) wired into SvelteKit 3 hooks. `@auth/sveltekit` depends on `$env/*`, which
// SvelteKit 3 removed, so this is the same integration written against `$app/env/private`.
import { Auth, type AuthConfig } from '@auth/core';
import { getToken } from '@auth/core/jwt';
import Credentials from '@auth/core/providers/credentials';
import GitHub from '@auth/core/providers/github';
import type { Provider } from '@auth/core/providers';
import { AUTH_SECRET, DEV_LOGIN, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, NODE_ENV } from '$app/env/private';

export const AUTH_BASE = '/auth';
export const devLoginEnabled = () => !!DEV_LOGIN && NODE_ENV !== 'production';
export const githubEnabled = () => !!(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);

let config: AuthConfig | null = null;
export function authConfig(): AuthConfig {
  if (config) return config;
  const providers: Provider[] = [];
  if (githubEnabled()) {
    providers.push(
      GitHub({
        clientId: GITHUB_CLIENT_ID,
        clientSecret: GITHUB_CLIENT_SECRET,
        authorization: { params: { scope: 'read:user repo' } },
      }),
    );
  }
  if (devLoginEnabled()) {
    providers.push(
      Credentials({
        id: 'dev',
        name: 'Developer',
        credentials: {},
        authorize: async () => ({ id: `dev:${DEV_LOGIN}`, name: DEV_LOGIN ?? 'dev' }),
      }),
    );
  }
  config = {
    basePath: AUTH_BASE,
    providers,
    secret: AUTH_SECRET,
    trustHost: true,
    session: { strategy: 'jwt', maxAge: 7 * 24 * 3600 },
    pages: { signIn: '/login', error: '/login' },
    callbacks: {
      jwt({ token, account, profile }) {
        if (account?.provider === 'github') {
          token.login = (profile as { login?: string } | undefined)?.login ?? token.name ?? 'unknown';
          token.accessToken = account.access_token;
          token.dev = false;
        } else if (account?.provider === 'dev') {
          token.login = DEV_LOGIN ?? 'dev';
          token.dev = true;
        }
        return token;
      },
      // The public /auth/session payload never contains the GitHub token.
      session({ session, token }) {
        return { ...session, user: { ...session.user, login: String(token.login ?? '') } };
      },
    },
  };
  return config;
}

export function handleAuthRequest(request: Request): Promise<Response> {
  return Auth(request, authConfig());
}

export interface SessionUser {
  login: string;
  name: string | null;
  image: string | null;
  dev: boolean;
  /** server-side only */
  accessToken: string | undefined;
}

/** Reads the session straight from the encrypted session cookie (no HTTP round trip). */
export async function readSession(request: Request): Promise<SessionUser | null> {
  const secureCookie = new URL(request.url).protocol === 'https:';
  const token = await getToken({
    req: request,
    secret: AUTH_SECRET,
    secureCookie,
    salt: secureCookie ? '__Secure-authjs.session-token' : 'authjs.session-token',
  }).catch(() => null);
  if (!token || typeof token.login !== 'string' || !token.login) return null;
  if (token.dev === true && !devLoginEnabled()) return null;
  return {
    login: token.login,
    name: typeof token.name === 'string' ? token.name : null,
    image: typeof token.picture === 'string' ? token.picture : null,
    dev: token.dev === true,
    accessToken: typeof token.accessToken === 'string' ? token.accessToken : undefined,
  };
}

/** A CSRF token for Auth.js form posts (sign in / sign out), plus the cookie to set if it is new. */
export async function csrf(request: Request): Promise<{ token: string; setCookie: string[] }> {
  const res = await Auth(
    new Request(new URL(`${AUTH_BASE}/csrf`, request.url), {
      headers: { cookie: request.headers.get('cookie') ?? '' },
    }),
    authConfig(),
  );
  const body = (await res.json()) as { csrfToken: string };
  return { token: body.csrfToken, setCookie: res.headers.getSetCookie() };
}
