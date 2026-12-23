// GitHub App helpers shared by the orchestrator (webhooks, check runs, comments) and the worker
// (installation tokens for cloning, check-run progress, spec PRs).
import { App } from '@octokit/app';
import { Octokit } from '@octokit/rest';
import { Webhooks } from '@octokit/webhooks';
import type { RunStatus } from '@air/shared';

export type RestOctokit = InstanceType<typeof Octokit>;

export interface GithubAppConfig {
  appId: string;
  privateKey: string;
  webhookSecret?: string | undefined;
  apiBase?: string | undefined;
}

export const CHECK_NAME = 'AI visual review';
export const RERUN_ACTION = 'rerun';

/** PEM keys often arrive with literal "\n" in env files. */
export function normalizePrivateKey(key: string): string {
  return key.includes('\\n') ? key.replace(/\\n/g, '\n') : key;
}

export class GithubApp {
  readonly app: App<{ Octokit: typeof Octokit }>;
  private readonly webhooks: Webhooks | null;
  private readonly apiBase: string;

  constructor(cfg: GithubAppConfig) {
    this.apiBase = cfg.apiBase ?? 'https://api.github.com';
    const BaseOctokit = Octokit.defaults({ baseUrl: this.apiBase });
    this.app = new App({
      appId: cfg.appId,
      privateKey: normalizePrivateKey(cfg.privateKey),
      Octokit: BaseOctokit as typeof Octokit,
    });
    this.webhooks = cfg.webhookSecret ? new Webhooks({ secret: cfg.webhookSecret }) : null;
  }

  static fromEnv(env: {
    GITHUB_APP_ID?: string | undefined;
    GITHUB_PRIVATE_KEY?: string | undefined;
    GITHUB_WEBHOOK_SECRET?: string | undefined;
    GITHUB_API_BASE?: string | undefined;
  }): GithubApp | null {
    if (!env.GITHUB_APP_ID || !env.GITHUB_PRIVATE_KEY) return null;
    return new GithubApp({
      appId: env.GITHUB_APP_ID,
      privateKey: env.GITHUB_PRIVATE_KEY,
      webhookSecret: env.GITHUB_WEBHOOK_SECRET,
      apiBase: env.GITHUB_API_BASE,
    });
  }

  /** Verifies `X-Hub-Signature-256` over the raw body. */
  async verify(rawBody: string, signature: string | undefined): Promise<boolean> {
    if (!this.webhooks || !signature) return false;
    try {
      return await this.webhooks.verify(rawBody, signature);
    } catch {
      return false;
    }
  }

  installation(installationId: number): Promise<RestOctokit> {
    return this.app.getInstallationOctokit(installationId) as Promise<RestOctokit>;
  }

  /** Short-lived installation token (for `git clone https://x-access-token:<token>@github.com/...`). */
  async installationToken(installationId: number): Promise<string> {
    const res = await this.app.octokit.request('POST /app/installations/{installation_id}/access_tokens', {
      installation_id: installationId,
    });
    return res.data.token;
  }
}

// ── check runs ─────────────────────────────────────────────────────────────
export interface CheckState {
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'neutral' | 'cancelled' | 'action_required' | 'skipped';
  title: string;
}

/** How a run status shows up on the PR. `awaiting_review` asks a human (action_required). */
export function checkStateFor(status: RunStatus): CheckState {
  switch (status) {
    case 'pending_preview':
      return { status: 'queued', title: 'Waiting for the preview deployment' };
    case 'planning':
      return { status: 'in_progress', title: 'Planning scenarios from the diff' };
    case 'awaiting_plan_approval':
      return { status: 'in_progress', title: 'Plan ready — waiting for approval' };
    case 'queued':
      return { status: 'queued', title: 'Queued for a browser worker' };
    case 'running':
      return { status: 'in_progress', title: 'AI is testing the preview' };
    case 'paused':
      return { status: 'in_progress', title: 'Paused by a reviewer' };
    case 'awaiting_review':
      return {
        status: 'completed',
        conclusion: 'action_required',
        title: 'Tested — waiting for human review',
      };
    case 'completed':
      return { status: 'completed', conclusion: 'success', title: 'Review submitted' };
    case 'failed':
      return { status: 'completed', conclusion: 'failure', title: 'The AI review run failed' };
    case 'aborted':
      return { status: 'completed', conclusion: 'cancelled', title: 'Run aborted' };
  }
}

export async function createCheckRun(
  octo: RestOctokit,
  p: {
    owner: string;
    repo: string;
    headSha: string;
    detailsUrl: string;
    runId: string;
    status: RunStatus;
    summary?: string;
  },
): Promise<number> {
  const st = checkStateFor(p.status);
  const res = await octo.rest.checks.create({
    owner: p.owner,
    repo: p.repo,
    name: CHECK_NAME,
    head_sha: p.headSha,
    details_url: p.detailsUrl,
    external_id: p.runId,
    status: st.status,
    ...(st.conclusion ? { conclusion: st.conclusion } : {}),
    output: { title: st.title, summary: p.summary ?? st.title },
    actions: [
      { label: 'Re-run AI review', description: 'Start a new run for this commit', identifier: RERUN_ACTION },
    ],
  });
  return res.data.id;
}

export async function updateCheckRun(
  octo: RestOctokit,
  p: {
    owner: string;
    repo: string;
    checkRunId: number;
    status: RunStatus;
    summary?: string;
    text?: string;
    detailsUrl?: string;
  },
): Promise<void> {
  const st = checkStateFor(p.status);
  await octo.rest.checks.update({
    owner: p.owner,
    repo: p.repo,
    check_run_id: p.checkRunId,
    status: st.status,
    ...(st.conclusion ? { conclusion: st.conclusion, completed_at: new Date().toISOString() } : {}),
    ...(p.detailsUrl ? { details_url: p.detailsUrl } : {}),
    output: {
      title: st.title,
      summary: (p.summary ?? st.title).slice(0, 65_000),
      ...(p.text ? { text: p.text.slice(0, 65_000) } : {}),
    },
  });
}

/** Reads a text file at a ref (null when missing). */
export async function readRepoFile(
  octo: RestOctokit,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    const res = await octo.rest.repos.getContent({ owner, repo, path, ref });
    const d = res.data as { type?: string; content?: string; encoding?: string };
    if (d.type !== 'file' || typeof d.content !== 'string') return null;
    return Buffer.from(d.content, (d.encoding as BufferEncoding | undefined) ?? 'base64').toString('utf8');
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

/** Open PR for a branch (first match), if any. */
export async function findPullRequest(octo: RestOctokit, owner: string, repo: string, branch: string) {
  const res = await octo.rest.pulls.list({
    owner,
    repo,
    head: `${owner}:${branch}`,
    state: 'open',
    per_page: 1,
  });
  const pr = res.data[0];
  return pr
    ? { number: pr.number, title: pr.title, body: pr.body ?? '', baseRef: pr.base.ref, baseSha: pr.base.sha }
    : null;
}
