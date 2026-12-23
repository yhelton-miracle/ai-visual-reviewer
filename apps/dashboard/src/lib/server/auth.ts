// Auth.js (via @auth/core) wired into SvelteKit 3 hooks. `@auth/sveltekit` depends on `$env/*`, which
// SvelteKit 3 removed, so this is the same integration written against `$app/env/private`.
import { Auth, type AuthConfig } from '@auth/core';
import { getToken } from '@auth/core/jwt';
import Credentials from '@auth/core/providers/credentials';
import GitHub from '@auth/core/providers/github';
import Google from '@auth/core/providers/google';
import type { Provider } from '@auth/core/providers';
import {
  AUTH_SECRET,
  DEV_LOGIN,
  GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  NODE_ENV,
} from '$app/env/private';
import { orchestrator } from './orchestrator.ts';

export const AUTH_BASE = '/auth';
export const devLoginEnabled = () => !!DEV_LOGIN && NODE_ENV !== 'production';
export const githubEnabled = () => !!(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);
export const googleEnabled = () => !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

export interface Identity {
  provider: string;
  providerAccountId: string;
  login: string;
  name?: string | null;
  avatarUrl?: string | null;
  email?: string | null;
}

const uidCache = new Map<string, { id: string; at: number }>();
/** Registers/refreshes the human in the orchestrator and returns their user id (cached 10 min). */
export async function resolveUserId(i: Identity): Promise<string | null> {
  const key = `${i.provider}:${i.providerAccountId}`;
  const hit = uidCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.id;
  try {
    const r = await orchestrator.upsertUser(i);
    uidCache.set(key, { id: r.user.id, at: Date.now() });
    return r.user.id;
  } catch {
    return null;
  }
}

/** Drops cached user ids (after account deletion, so a later sign-in creates a fresh user). */
export function forgetUserId(uid: string) {
  for (const [k, v] of uidCache) if (v.id === uid) uidCache.delete(k);
}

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
  if (googleEnabled()) {
    providers.push(Google({ clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET }));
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
      async jwt({ token, account, profile }) {
        if (!account) return token;
        const p = (profile ?? {}) as {
          login?: string;
          avatar_url?: string;
          picture?: string;
          email?: string;
          name?: string;
        };
        if (account.provider === 'github') {
          token.login = p.login ?? token.name ?? 'unknown';
          token.accessToken = account.access_token;
          token.dev = false;
        } else if (account.provider === 'google') {
          token.login = (p.email ?? '').split('@')[0] || p.name || 'user';
          token.accessToken = undefined; // a Google token grants nothing on GitHub
          token.dev = false;
        } else if (account.provider === 'dev') {
          token.login = DEV_LOGIN ?? 'dev';
          token.dev = true;
        }
        token.provider = account.provider;
        token.providerAccountId =
          account.provider === 'dev' ? String(token.login) : account.providerAccountId;
        token.uid = await resolveUserId({
          provider: account.provider,
          providerAccountId: String(token.providerAccountId),
          login: String(token.login),
          name: p.name ?? token.name ?? null,
          avatarUrl: p.avatar_url ?? p.picture ?? token.picture ?? null,
          email: p.email ?? token.email ?? null,
        });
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
  /** orchestrator user id (null only while the orchestrator is unreachable) */
  id: string | null;
  provider: string;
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
  const provider =
    typeof token.provider === 'string' ? token.provider : token.dev === true ? 'dev' : 'github';
  const providerAccountId =
    typeof token.providerAccountId === 'string'
      ? token.providerAccountId
      : provider === 'dev'
        ? token.login
        : token.sub;
  // Sessions minted before Phase 9 (or while the orchestrator was down) carry no uid: resolve lazily.
  const id =
    typeof token.uid === 'string'
      ? token.uid
      : providerAccountId
        ? await resolveUserId({
            provider,
            providerAccountId,
            login: token.login,
            name: typeof token.name === 'string' ? token.name : null,
            avatarUrl: typeof token.picture === 'string' ? token.picture : null,
          })
        : null;
  return {
    id,
    provider,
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
