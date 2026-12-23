// Calls GitHub with the signed-in user's own OAuth token (server-side only, never sent to the browser).
import { GITHUB_API_BASE } from '$app/env/private';

const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
});

interface GhRepo {
  full_name: string;
  private: boolean;
  description: string | null;
  pushed_at: string | null;
  default_branch: string;
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean };
}

/** Repos the user can push to, most recently pushed first. */
export async function userRepos(token: string, q: string) {
  const res = await fetch(
    `${GITHUB_API_BASE}/user/repos?sort=pushed&per_page=100&affiliation=owner,collaborator,organization_member`,
    {
      headers: headers(token),
    },
  ).catch(() => null);
  if (!res?.ok) return [];
  const needle = q.toLowerCase();
  return ((await res.json()) as GhRepo[])
    .filter(
      (r) =>
        (r.permissions?.push || r.permissions?.admin || r.permissions?.maintain) &&
        (!needle || r.full_name.toLowerCase().includes(needle)),
    )
    .slice(0, 50)
    .map((r) => ({
      fullName: r.full_name,
      private: r.private,
      description: r.description,
      pushedAt: r.pushed_at,
    }));
}

/** Push access check for "Add repository". */
export async function userRepoAccess(token: string, owner: string, name: string) {
  const res = await fetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    {
      headers: headers(token),
    },
  ).catch(() => null);
  if (!res?.ok) return null;
  const r = (await res.json()) as GhRepo;
  return {
    push: !!(r.permissions?.push || r.permissions?.admin || r.permissions?.maintain),
    defaultBranch: r.default_branch,
    private: r.private,
  };
}
