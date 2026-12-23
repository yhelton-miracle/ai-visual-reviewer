import type { ViewerRole } from '@air/shared';
import { GITHUB_API_BASE } from '$app/env/private';
import { devLoginEnabled } from './auth.ts';

const cache = new Map<string, { role: ViewerRole | null; at: number }>();
const TTL = 60_000;

/**
 * What may this user do on a repo's runs? Reviewers (push access) control runs; readers watch.
 * Dev login (local only) is a reviewer everywhere. Local dev-run repos are visible to everyone signed in
 * when DEV_LOGIN is configured.
 */
export async function repoRole(
  user: { login: string; dev: boolean },
  repo: string,
  accessToken: string | undefined,
): Promise<ViewerRole | null> {
  if (user.dev) return 'reviewer';
  if (repo.startsWith('local/')) return devLoginEnabled() ? 'viewer' : null;
  if (!accessToken) return null;
  const key = `${user.login}:${repo}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.role;
  const res = await fetch(`${GITHUB_API_BASE}/repos/${repo}`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  }).catch(() => null);
  let role: ViewerRole | null = null;
  if (res?.ok) {
    const body = (await res.json()) as {
      permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; pull?: boolean };
    };
    const p = body.permissions ?? {};
    role = p.admin || p.maintain || p.push ? 'reviewer' : p.pull ? 'viewer' : null;
  }
  cache.set(key, { role, at: Date.now() });
  return role;
}
