// Phase 9.3: git hosting behind one interface. Today: GitHub through the App installation or a workspace
// personal access token. Bitbucket is reserved (same shape, not implemented).
import { Octokit } from '@octokit/rest';
import type { RunStatus } from '@air/shared';
import {
  CHECK_NAME,
  checkStateFor,
  createCheckRun,
  updateCheckRun,
  type GithubApp,
  type RestOctokit,
} from './index.ts';

export interface GitAccess {
  octo: RestOctokit;
  /** For `git clone https://x-access-token:<token>@…` (minted on demand) — never logged or sent to the LLM. */
  token: () => Promise<string>;
  via: 'app' | 'token';
}

export function tokenOctokit(token: string, apiBase = 'https://api.github.com'): RestOctokit {
  return new Octokit({ auth: token, baseUrl: apiBase, userAgent: 'ai-visual-reviewer' });
}

/** App installation first (check runs, bot identity); else the workspace's PAT; else nothing. */
export async function openGitAccess(
  gh: GithubApp | null,
  repo: { installationId: number | null },
  pat: () => Promise<string | null>,
  apiBase?: string,
): Promise<GitAccess | null> {
  if (gh && repo.installationId) {
    const id = repo.installationId;
    return { octo: await gh.installation(id), token: () => gh.installationToken(id), via: 'app' };
  }
  const t = await pat();
  return t ? { octo: tokenOctokit(t, apiBase), token: async () => t, via: 'token' } : null;
}

export type GitAccessResolver = (repo: {
  id: string;
  installationId: number | null;
  workspaceId: string | null;
}) => Promise<GitAccess | null>;

/** Commit-status mapping for token access (personal tokens cannot create check runs). */
export function commitStateFor(status: RunStatus): 'pending' | 'success' | 'failure' | 'error' {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'failure';
  if (status === 'aborted') return 'error';
  return 'pending';
}

/**
 * Mirrors a run status on the commit: a check run through the App (created when `checkRunId` is null),
 * a commit status (context "AI visual review") through a token. Returns the check run id, if any.
 */
export async function reportStatus(
  a: GitAccess,
  p: {
    owner: string;
    repo: string;
    sha: string;
    runId: string;
    checkRunId: number | null;
    status: RunStatus;
    /** Empty string keeps the current details URL. */
    detailsUrl: string;
    summary?: string;
    conclusion?: 'success' | 'failure' | 'neutral';
    title?: string;
  },
): Promise<number | null> {
  if (a.via === 'app') {
    if (p.checkRunId) {
      await updateCheckRun(a.octo, {
        owner: p.owner,
        repo: p.repo,
        checkRunId: p.checkRunId,
        status: p.status,
        ...(p.detailsUrl ? { detailsUrl: p.detailsUrl } : {}),
        ...(p.summary ? { summary: p.summary } : {}),
        ...(p.conclusion ? { conclusion: p.conclusion } : {}),
        ...(p.title ? { title: p.title } : {}),
      });
      return p.checkRunId;
    }
    return createCheckRun(a.octo, {
      owner: p.owner,
      repo: p.repo,
      headSha: p.sha,
      detailsUrl: p.detailsUrl,
      runId: p.runId,
      status: p.status,
      ...(p.summary ? { summary: p.summary } : {}),
    });
  }
  // Commit statuses have no "neutral": a run awaiting human review stays pending.
  const state =
    p.conclusion === 'failure'
      ? 'failure'
      : p.conclusion === 'success'
        ? 'success'
        : p.conclusion === 'neutral'
          ? p.status === 'completed'
            ? 'success'
            : 'pending'
          : commitStateFor(p.status);
  await a.octo.rest.repos.createCommitStatus({
    owner: p.owner,
    repo: p.repo,
    sha: p.sha,
    state,
    context: CHECK_NAME,
    ...(p.detailsUrl ? { target_url: p.detailsUrl } : {}),
    description: (p.title ?? checkStateFor(p.status).title).slice(0, 140),
  });
  return null;
}

// ── reads used by "Add repository" and "New run" ──────────────────────────
export interface RepoInfo {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
  description: string | null;
  permissions: { admin: boolean; push: boolean; pull: boolean };
}

export async function getRepoInfo(octo: RestOctokit, owner: string, name: string): Promise<RepoInfo> {
  const { data } = await octo.rest.repos.get({ owner, repo: name });
  return {
    owner: data.owner.login,
    name: data.name,
    fullName: data.full_name,
    defaultBranch: data.default_branch,
    private: data.private,
    htmlUrl: data.html_url,
    description: data.description ?? null,
    permissions: {
      admin: !!data.permissions?.admin,
      push: !!(data.permissions?.push || data.permissions?.maintain || data.permissions?.admin),
      pull: !!data.permissions?.pull,
    },
  };
}

export interface PullSummary {
  number: number;
  title: string;
  author: string | null;
  authorAvatar: string | null;
  headRef: string;
  headSha: string;
  baseRef: string;
  draft: boolean;
  updatedAt: string;
  htmlUrl: string;
}

const toPull = (p: {
  number: number;
  title: string;
  user: { login: string; avatar_url: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  draft?: boolean;
  updated_at: string;
  html_url: string;
}): PullSummary => ({
  number: p.number,
  title: p.title,
  author: p.user?.login ?? null,
  authorAvatar: p.user?.avatar_url ?? null,
  headRef: p.head.ref,
  headSha: p.head.sha,
  baseRef: p.base.ref,
  draft: !!p.draft,
  updatedAt: p.updated_at,
  htmlUrl: p.html_url,
});

export async function listOpenPulls(
  octo: RestOctokit,
  owner: string,
  name: string,
  limit = 30,
): Promise<PullSummary[]> {
  const { data } = await octo.rest.pulls.list({
    owner,
    repo: name,
    state: 'open',
    sort: 'updated',
    direction: 'desc',
    per_page: limit,
  });
  return data.map(toPull);
}

export async function getPull(octo: RestOctokit, owner: string, name: string, n: number) {
  const { data } = await octo.rest.pulls.get({ owner, repo: name, pull_number: n });
  const state: 'open' | 'closed' | 'merged' = data.merged_at
    ? 'merged'
    : data.state === 'open'
      ? 'open'
      : 'closed';
  return { ...toPull(data), body: data.body ?? '', baseSha: data.base.sha, state };
}

export async function branchHead(
  octo: RestOctokit,
  owner: string,
  name: string,
  branch: string,
): Promise<string> {
  const { data } = await octo.rest.repos.getBranch({ owner, repo: name, branch });
  return data.commit.sha;
}

export async function listBranches(
  octo: RestOctokit,
  owner: string,
  name: string,
  limit = 100,
): Promise<string[]> {
  const { data } = await octo.rest.repos.listBranches({ owner, repo: name, per_page: limit });
  return data.map((b) => b.name);
}

/** Hosts whose commit statuses carry a preview URL (Vercel, Netlify, Cloudflare Pages, Render…). */
const PREVIEW_STATUS = /(vercel|netlify|cloudflare|pages|render|preview|deploy)/i;

/**
 * Finds a preview URL for a commit: the newest successful GitHub deployment status (environment URL), else
 * a successful commit status from a known preview host. Null when nothing is deployed yet.
 */
export async function detectPreviewUrl(
  octo: RestOctokit,
  owner: string,
  name: string,
  sha: string,
  envPattern?: (env: string) => boolean,
): Promise<{ url: string; source: string } | null> {
  const deps = await octo.rest.repos
    .listDeployments({ owner, repo: name, sha, per_page: 20 })
    .catch(() => ({ data: [] }));
  for (const dep of deps.data) {
    if (envPattern && !envPattern(dep.environment)) continue;
    const st = await octo.rest.repos
      .listDeploymentStatuses({ owner, repo: name, deployment_id: dep.id, per_page: 10 })
      .catch(() => ({ data: [] }));
    const ok = st.data.find((s) => s.state === 'success' && (s.environment_url || s.target_url));
    if (ok) return { url: (ok.environment_url || ok.target_url)!, source: `deployment:${dep.environment}` };
  }
  const statuses = await octo.rest.repos
    .getCombinedStatusForRef({ owner, repo: name, ref: sha })
    .catch(() => null);
  const st = statuses?.data.statuses.find(
    (s) => s.state === 'success' && s.target_url && PREVIEW_STATUS.test(s.context),
  );
  if (st?.target_url && /^https?:\/\//.test(st.target_url))
    return { url: st.target_url, source: `status:${st.context}` };
  return null;
}

export { parseRepoRef } from '@air/shared';

/** Repos the token's user can push to, newest activity first (for the "Add repository" picker). */
export async function listUserRepos(octo: RestOctokit, q = '', limit = 50) {
  const { data } = await octo.rest.repos.listForAuthenticatedUser({
    sort: 'pushed',
    per_page: 100,
    affiliation: 'owner,collaborator,organization_member',
  });
  const needle = q.toLowerCase();
  return data
    .filter(
      (r) =>
        (r.permissions?.push || r.permissions?.admin) &&
        (!needle || r.full_name.toLowerCase().includes(needle)),
    )
    .slice(0, limit)
    .map((r) => ({
      fullName: r.full_name,
      private: r.private,
      description: r.description ?? null,
      pushedAt: r.pushed_at ?? null,
    }));
}
