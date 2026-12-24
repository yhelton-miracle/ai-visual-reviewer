import {
  cancelOlderRuns,
  createRun,
  findRunBySha,
  getRepoByName,
  updateRun,
  upsertRepo,
  type Db,
  type Queue,
  type RepoRow,
  type RunRow,
} from '@air/db';
import {
  findPullRequest,
  readRepoFile,
  reportStatus,
  type GitAccessResolver,
  type GithubApp,
  type RestOctokit,
} from '@air/github';
import { accessFor } from '../connections/access.ts';
import {
  ConfigError,
  defaultConfig,
  extractTaskIds,
  globMatch,
  JOB_NAMES,
  parseConfig,
  parseConfigObject,
  previewUrlDenied,
  TERMINAL_RUN_STATUSES,
  type AiReviewConfig,
  type RunStatus,
} from '@air/shared';

export interface TriggerDeps {
  db: Db;
  gh: GithubApp | null;
  /** Phase 9.3: App installation or a GitHub connection, per repo. */
  gitAccess?: GitAccessResolver;
  queue: Queue | null;
  dashboardUrl: string;
  denylist: string;
  log: { info(o: object, m?: string): void; warn(o: object, m?: string): void };
  /** Phase 9.6: per-workspace run quota; returns the refusal reason or null. */
  quota?: (workspaceId: string) => Promise<string | null>;
}

export const ACTIVE: RunStatus[] = [
  'pending_preview',
  'planning',
  'awaiting_plan_approval',
  'queued',
  'running',
  'paused',
];

interface RepoRef {
  owner: string;
  name: string;
  installationId: number | null;
}

export async function loadConfig(
  octo: RestOctokit | null,
  repo: RepoRow,
  sha: string,
): Promise<{ config: AiReviewConfig; warnings: string[] }> {
  const fallback = repo.defaultConfig ? parseConfigLenient(repo.defaultConfig) : defaultConfig();
  if (!octo) return { config: fallback, warnings: [] };
  const text = await readRepoFile(octo, repo.owner, repo.name, '.ai-review.yml', sha).catch(() => null);
  if (text === null)
    return { config: fallback, warnings: ['No .ai-review.yml found at this commit — using defaults.'] };
  try {
    return { config: parseConfig(text), warnings: [] };
  } catch (e) {
    const msg = e instanceof ConfigError ? e.message : String(e);
    return { config: fallback, warnings: [`.ai-review.yml is invalid, using defaults: ${msg}`] };
  }
}

function parseConfigLenient(raw: unknown): AiReviewConfig {
  try {
    return parseConfigObject(raw);
  } catch {
    return defaultConfig();
  }
}

/**
 * Creates a run for a pushed commit (§5.14): cancels older unfinished runs of the branch, opens the
 * "AI visual review" check run. Skips the base branch and commits that already have an active run.
 */
export async function triggerForCommit(
  d: TriggerDeps,
  ref: RepoRef,
  p: {
    branch: string;
    headSha: string;
    prNumber?: number | null;
    baseSha?: string | null;
    prTitle?: string;
    prBody?: string;
    commitMessages?: string[];
  },
): Promise<RunRow | null> {
  const repo = await upsertRepo(d.db, {
    owner: ref.owner,
    name: ref.name,
    installationId: ref.installationId,
  });
  const access = await accessFor(d, repo).catch(() => null);
  const octo = access?.octo ?? null;
  const { config, warnings } = await loadConfig(octo, repo, p.headSha);
  if (p.branch === config.app.baseBranch) return null;

  const existing = await findRunBySha(d.db, repo.id, p.headSha, ACTIVE);
  if (existing) {
    // push + pull_request for the same commit: keep one run, remember the PR
    if (p.prNumber && !existing.prNumber) {
      await updateRun(d.db, existing.id, {
        prNumber: p.prNumber,
        baseSha: p.baseSha ?? existing.baseSha,
        meta: { ...existing.meta, prTitle: p.prTitle, prBody: p.prBody },
      });
    }
    return null;
  }

  if (repo.workspaceId && d.quota) {
    const over = await d.quota(repo.workspaceId);
    if (over) {
      d.log.warn({ repo: `${repo.owner}/${repo.name}`, sha: p.headSha, reason: over }, 'run skipped: quota');
      return null;
    }
  }

  let pr = p.prNumber
    ? { number: p.prNumber, title: p.prTitle ?? '', body: p.prBody ?? '', baseSha: p.baseSha ?? null }
    : null;
  if (!pr && octo) {
    const found = await findPullRequest(octo, repo.owner, repo.name, p.branch).catch(() => null);
    if (found) pr = { number: found.number, title: found.title, body: found.body, baseSha: found.baseSha };
  }
  const texts = [p.branch, pr?.title, pr?.body, ...(p.commitMessages ?? [])];
  const run = await createRun(d.db, {
    repoId: repo.id,
    branch: p.branch,
    headSha: p.headSha,
    baseSha: pr?.baseSha ?? null,
    prNumber: pr?.number ?? null,
    trigger: 'webhook',
    config,
    status: 'pending_preview',
    meta: {
      ...(pr ? { prTitle: pr.title, prBody: pr.body } : {}),
      commitMessages: p.commitMessages ?? [],
      warnings,
      baseBranch: config.app.baseBranch,
      clickupTaskIds: extractTaskIds(texts, config.report.clickup.taskIdPatterns),
    },
  });
  const cancelled = await cancelOlderRuns(d.db, repo.id, p.branch, run.id);
  if (cancelled.length) d.log.info({ runId: run.id, cancelled }, 'superseded older runs');

  await openStatus(d, run, repo, warnings);
  return run;
}

/** Opens the PR check (App) or commit status (token) for a new run. */
export async function openStatus(
  d: Pick<TriggerDeps, 'db' | 'gh' | 'gitAccess' | 'dashboardUrl' | 'log'>,
  run: RunRow,
  repo: RepoRow,
  warnings: string[] = [],
) {
  if (run.meta.quiet) return;
  const access = await accessFor(d, repo).catch(() => null);
  if (!access) return;
  try {
    const checkRunId = await reportStatus(access, {
      owner: repo.owner,
      repo: repo.name,
      sha: run.headSha,
      runId: run.id,
      checkRunId: null,
      status: run.status,
      detailsUrl: `${d.dashboardUrl}/runs/${run.id}`,
      ...(warnings.length ? { summary: warnings.map((w) => `⚠️ ${w}`).join('\n') } : {}),
    });
    if (checkRunId) await updateRun(d.db, run.id, { checkRunId });
  } catch (e) {
    d.log.warn({ err: e, runId: run.id }, 'could not create check run');
  }
}

/** Preview ready → remember its URL and start planning. */
export async function startWithPreview(
  d: TriggerDeps,
  run: RunRow,
  previewUrl: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // Phase 10: app runs carry a stand-in app:// URL; the denylist only guards real (web) preview URLs.
  const appRun =
    (run.config as { target?: { platform?: string } }).target?.platform !== undefined &&
    (run.config as { target: { platform: string } }).target.platform !== 'web' &&
    previewUrl.startsWith('app://');
  if (!appRun && previewUrlDenied(previewUrl, d.denylist)) {
    await updateRun(d.db, run.id, {
      status: 'failed',
      error: `Preview URL ${previewUrl} is on the production denylist`,
      finishedAt: new Date(),
    });
    await syncCheck(
      d,
      run.id,
      'failed',
      `Refused to test ${previewUrl}: it matches PRODUCTION_URL_DENYLIST.`,
    );
    return { ok: false, reason: 'preview URL is denied' };
  }
  await updateRun(d.db, run.id, { previewUrl });
  await d.queue?.send(JOB_NAMES.planRun, { runId: run.id }, { singletonKey: run.id });
  return { ok: true };
}

export async function onDeploymentStatus(
  d: TriggerDeps,
  ref: RepoRef,
  p: {
    state: string;
    environment: string;
    sha: string;
    environmentUrl?: string | null;
    targetUrl?: string | null;
  },
) {
  if (p.state !== 'success') return;
  const repo = await getRepoByName(d.db, ref.owner, ref.name);
  if (!repo) return;
  const run = await findRunBySha(d.db, repo.id, p.sha, ['pending_preview']);
  if (!run) return;
  const cfg = run.config as AiReviewConfig;
  if (
    cfg.preview.source !== 'github-deployments' ||
    !globMatch(p.environment, cfg.preview.environmentPattern)
  )
    return;
  const url = p.environmentUrl || p.targetUrl;
  if (!url) return;
  await startWithPreview(d, run, url);
}

/** "Re-run AI review" on the check run → a fresh run for the same commit. */
export async function rerunFromCheck(d: TriggerDeps, ref: RepoRef, headSha: string): Promise<RunRow | null> {
  const repo = await getRepoByName(d.db, ref.owner, ref.name);
  if (!repo) return null;
  const prev = await findRunBySha(d.db, repo.id, headSha);
  if (!prev) return null;
  if (!TERMINAL_RUN_STATUSES.includes(prev.status) && prev.status !== 'awaiting_review') return null;
  const run = await triggerForCommit(d, ref, {
    branch: prev.branch,
    headSha,
    prNumber: prev.prNumber,
    baseSha: prev.baseSha,
    ...(prev.meta.prTitle ? { prTitle: prev.meta.prTitle } : {}),
    ...(prev.meta.prBody ? { prBody: prev.meta.prBody } : {}),
    ...(prev.meta.commitMessages ? { commitMessages: prev.meta.commitMessages } : {}),
  });
  if (run && prev.previewUrl) await startWithPreview(d, run, prev.previewUrl);
  return run;
}

/** Mirrors a run status on its check run (no-op without GitHub). */
export async function syncCheck(
  d: Pick<TriggerDeps, 'db' | 'gh' | 'gitAccess' | 'log'> & { dashboardUrl?: string },
  runId: string,
  status: RunStatus,
  summary?: string,
) {
  if (!d.gh && !d.gitAccess) return;
  const { getRun, getRepo } = await import('@air/db');
  const run = await getRun(d.db, runId);
  const repo = run && (await getRepo(d.db, run.repoId));
  if (!run || !repo || run.meta.quiet) return;
  try {
    const access = await accessFor(d, repo);
    // App runs without a check run (e.g. created before install) are left alone.
    if (!access || (access.via === 'app' && !run.checkRunId)) return;
    await reportStatus(access, {
      owner: repo.owner,
      repo: repo.name,
      sha: run.headSha,
      runId: run.id,
      checkRunId: run.checkRunId,
      status,
      detailsUrl: d.dashboardUrl ? `${d.dashboardUrl}/runs/${run.id}` : '',
      ...(summary ? { summary } : {}),
    });
  } catch (e) {
    d.log.warn({ err: e, runId }, 'could not update check run');
  }
}
