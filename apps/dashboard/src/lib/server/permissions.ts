import type { ViewerRole } from '@air/shared';
import { GITHUB_API_BASE } from '$app/env/private';
import { devLoginEnabled } from './auth.ts';

export interface RepoAccess {
  role: ViewerRole | null;
  /** admin/maintain on GitHub: may trust the repo (run its setup script) and manage its secrets. */
  admin: boolean;
}

const cache = new Map<string, { access: RepoAccess; at: number }>();
/** §5.25 asks for ≤ 5 min; 60 s keeps revoked access short-lived. */
const TTL = 60_000;

/**
 * What may this user do on a repo? Reviewers (push access) control runs; readers watch; admins/maintainers
 * also manage trust and secrets. Dev login (local only) is an admin everywhere. Local dev-run repos are
 * visible to everyone signed in when DEV_LOGIN is configured.
 */
export async function repoAccess(
  user: { login: string; dev: boolean },
  repo: string,
  accessToken: string | undefined,
): Promise<RepoAccess> {
  if (user.dev) return { role: 'reviewer', admin: true };
  if (repo.startsWith('local/')) return { role: devLoginEnabled() ? 'viewer' : null, admin: false };
  if (!accessToken) return { role: null, admin: false };
  const key = `${user.login}:${repo}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.access;
  const res = await fetch(`${GITHUB_API_BASE}/repos/${repo}`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  }).catch(() => null);
  let access: RepoAccess = { role: null, admin: false };
  if (res?.ok) {
    const body = (await res.json()) as {
      permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; pull?: boolean };
    };
    const p = body.permissions ?? {};
    access = {
      role: p.admin || p.maintain || p.push ? 'reviewer' : p.pull ? 'viewer' : null,
      admin: !!(p.admin || p.maintain),
    };
  }
  cache.set(key, { access, at: Date.now() });
  return access;
}

export async function repoRole(
  user: { login: string; dev: boolean },
  repo: string,
  accessToken: string | undefined,
): Promise<ViewerRole | null> {
  return (await repoAccess(user, repo, accessToken)).role;
}
