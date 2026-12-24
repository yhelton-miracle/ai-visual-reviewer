import { isAbsolute, resolve, sep } from 'node:path';
import {
  addRunUsage,
  getRepo,
  getRun,
  latestPlan,
  loadRepoSecrets,
  materializePlan,
  savePlan,
  setRunStatus,
  updateRun,
  type Db,
  type RepoRow,
  type RunRow,
} from '@air/db';
import {
  openGitAccess,
  publishRunSummary,
  reportStatus,
  type GitAccessResolver,
  type GithubApp,
} from '@air/github';
import { JOB_NAMES, type AiReviewConfig, type Plan, type RunStatus } from '@air/shared';
import { signJwt, WORKER_TOKEN_TTL_SEC } from '@air/shared/jwt';
import { planChange } from './agent/planner.ts';
import type { LlmClient } from './llm/types.ts';
import type { LlmResolver, RunLlm } from './llm/resolve.ts';
import type { NetGuard } from './browser/net-guard.ts';
import { checkout, type Checkout } from './repo/checkout.ts';
import { buildDiffContext } from './repo/diff.ts';
import { DbRecorder } from './run/db-recorder.ts';
import type { RunSink } from './run/controller.ts';
import { executeRun } from './run/execute.ts';
import { wireLive } from './run/live-wiring.ts';
import { UploadQueue, type Storage } from '@air/db';

export interface JobDeps {
  db: Db;
  gh: GithubApp | null;
  /** Phase 9.3: App installation or a GitHub connection, per repo (defaults to the App only). */
  gitAccess?: GitAccessResolver;
  storage: Storage | null;
  llm: LlmClient;
  plannerModel: string;
  executorModel: string;
  /** Beta server features (fallbacks, context editing); off with the scripted client. */
  serverFeatures: boolean;
  /** Phase 9.6: run trusted repos' auth setup scripts at all (default true). */
  allowSetupScripts?: boolean;
  /** Phase 10: test native apps (build repo code, drive local devices). Default false. */
  allowAppTargets?: boolean;
  /** Phase 9.6: block browser requests to private addresses (absent = allowed). */
  netGuard?: NetGuard;
  /** Phase 9.5: per-repo provider, key and models. Without it every run uses `llm` and the env models. */
  llmFor?: LlmResolver;
  orchestratorUrl: string;
  workerSecret: string;
  secretsKey: string;
  headless: boolean;
  dashboardUrl: string;
  githubApiBase: string;
  enqueue: (name: string, data: { runId: string }) => Promise<unknown>;
  log: {
    info(o: object, m?: string): void;
    warn(o: object, m?: string): void;
    error(o: object, m?: string): void;
  };
  /** Tests: clone from a local path instead of GitHub. */
  cloneUrlFor?: (repo: RepoRow) => string;
}

/** https://api.github.com → https://github.com; GHES https://host/api/v3 → https://host. */
export function webBase(apiBase: string): string {
  const u = new URL(apiBase);
  if (u.hostname === 'api.github.com') return 'https://github.com';
  return `${u.protocol}//${u.host}`;
}

export function gitAccessFor(d: Pick<JobDeps, 'gh' | 'gitAccess'>, repo: RepoRow) {
  return d.gitAccess ? d.gitAccess(repo) : openGitAccess(d.gh, repo, async () => null);
}

export async function repoAccess(
  d: JobDeps,
  repo: RepoRow,
): Promise<{ cloneUrl: string; token: string | null }> {
  const access = await gitAccessFor(d, repo).catch(() => null);
  const token = access ? await access.token() : null;
  const cloneUrl = d.cloneUrlFor?.(repo) ?? `${webBase(d.githubApiBase)}/${repo.owner}/${repo.name}.git`;
  return { cloneUrl, token };
}

async function syncCheck(d: JobDeps, run: RunRow, repo: RepoRow, status: RunStatus, summary?: string) {
  if ((!d.gh && !d.gitAccess) || run.meta.quiet) return;
  try {
    const access = await gitAccessFor(d, repo);
    if (!access || (access.via === 'app' && !run.checkRunId)) return;
    await reportStatus(access, {
      owner: repo.owner,
      repo: repo.name,
      sha: run.headSha,
      runId: run.id,
      checkRunId: run.checkRunId,
      status,
      detailsUrl: `${d.dashboardUrl}/runs/${run.id}${status === 'awaiting_plan_approval' ? '/plan' : ''}`,
      ...(summary ? { summary } : {}),
    });
  } catch (e) {
    d.log.warn({ err: e, runId: run.id }, 'check run update failed');
  }
}

/** The model client for one run: the repo's workspace connection, else the env-configured client. */
export async function runLlm(d: JobDeps, repo: RepoRow): Promise<RunLlm> {
  if (d.llmFor) return d.llmFor(repo);
  return {
    llm: d.llm,
    plannerModel: d.plannerModel,
    executorModel: d.executorModel,
    serverFeatures: d.serverFeatures,
    provider: 'env',
  };
}

async function load(d: JobDeps, runId: string) {
  const run = await getRun(d.db, runId);
  const repo = run && (await getRepo(d.db, run.repoId));
  if (!run || !repo) throw new Error(`run ${runId} not found`);
  return { run, repo, config: run.config as AiReviewConfig };
}

/** plan_run (§5.15–5.16): checkout → diff → planner → plan v1 → awaiting approval (or queued). */
export async function runPlanJob(d: JobDeps, runId: string, signal?: AbortSignal): Promise<void> {
  const { run, repo, config } = await load(d, runId);
  if (run.status !== 'pending_preview' && run.status !== 'planning') {
    d.log.info({ runId, status: run.status }, 'plan_run skipped');
    return;
  }
  await setRunStatus(d.db, runId, 'planning');
  await syncCheck(d, run, repo, 'planning');
  let co: Checkout | null = null;
  try {
    const access = await repoAccess(d, repo);
    co = await checkout({
      ...access,
      headSha: run.headSha,
      baseSha: run.baseSha,
      baseBranch: config.app.baseBranch,
    });
    const diff = await buildDiffContext(co.dir, {
      baseSha: co.baseSha,
      headSha: run.headSha,
      include: config.paths.include,
      exclude: config.paths.exclude,
    });
    const meta = run.meta;
    const ai = await runLlm(d, repo);
    const result = await planChange(
      ai.llm,
      {
        config,
        diff,
        branch: run.branch,
        prTitle: meta.prTitle,
        prBody: meta.prBody,
        taskIds: meta.clickupTaskIds ?? [],
      },
      { model: ai.plannerModel, serverFeatures: ai.serverFeatures, ...(signal ? { signal } : {}) },
    );
    await addRunUsage(d.db, runId, result.tokensIn, result.tokensOut, result.cost);
    await savePlan(d.db, runId, result.plan, 'ai');
    await updateRun(d.db, runId, {
      baseSha: run.baseSha ?? co.baseSha,
      meta: {
        ...meta,
        commitMessages: meta.commitMessages?.length ? meta.commitMessages : diff.commitMessages,
        changedFiles: diff.files.map((f) => ({ path: f.path, status: f.status, kind: f.kind })),
        routeHints: diff.routeHints,
        truncatedFiles: diff.truncatedFiles,
        planSummary: result.plan.summary,
        aiProvider: ai.provider,
        plannerModel: ai.plannerModel,
      },
    });
    const featureCount = result.plan.features.length;
    const summary = `Planned ${featureCount} feature${featureCount === 1 ? '' : 's'} / ${result.plan.scenarios.length} scenarios.\n\n${result.plan.summary}`;
    if (config.review.requirePlanApproval) {
      await setRunStatus(d.db, runId, 'awaiting_plan_approval');
      await syncCheck(d, run, repo, 'awaiting_plan_approval', summary);
    } else {
      await materializePlan(d.db, runId, result.plan);
      await setRunStatus(d.db, runId, 'queued');
      await d.enqueue(JOB_NAMES.executeRun, { runId });
      await syncCheck(d, run, repo, 'queued', summary);
    }
    d.log.info({ runId, features: featureCount, attempts: result.attempts, cost: result.cost }, 'planned');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await setRunStatus(d.db, runId, 'failed', { error: `Planning failed: ${msg}` });
    await syncCheck(d, run, repo, 'failed', `Planning failed: ${msg}`);
    throw e;
  } finally {
    await co?.dispose();
  }
}

/** Resolves the setup script inside the checkout, refusing paths that escape it. */
export function resolveInside(dir: string, rel: string): string {
  const p = resolve(dir, rel);
  if (p !== dir && !p.startsWith(dir + sep)) throw new Error(`${rel} is outside the repository`);
  return p;
}

/**
 * Phase 10: what an app run needs before it starts. Building runs repository code, so it needs a trusted
 * repository; the app path must stay inside the checkout unless the repository is trusted.
 */
export async function prepareAppTarget(
  d: JobDeps,
  run: RunRow,
  repo: RepoRow,
  config: AiReviewConfig,
  co: Checkout | null,
  setCheckout: (c: Checkout) => void,
): Promise<{ appPath?: string; build?: { command: string; cwd: string } }> {
  const t = config.target;
  if (t.platform === 'web') return {};
  if (!d.allowAppTargets)
    throw new Error(
      'App testing is disabled on this server (ALLOW_APP_TARGETS). Ask the operator to enable it.',
    );
  if (t.build && !repo.trusted)
    throw new Error(
      '`target.build` runs repository code: mark this repository trusted in AI Visual Reviewer settings to build and test the app.',
    );
  const needsCheckout = Boolean(t.build) || Boolean(t.app && !isAbsolute(t.app));
  if (needsCheckout && !co) {
    co = await checkout({
      ...(await repoAccess(d, repo)),
      headSha: run.headSha,
      baseBranch: config.app.baseBranch,
    });
    setCheckout(co);
  }
  let appPath: string | undefined;
  if (t.app) {
    if (isAbsolute(t.app)) {
      if (!repo.trusted)
        throw new Error('`target.app` may be an absolute path only for trusted repositories.');
      appPath = t.app;
    } else appPath = resolveInside(co!.dir, t.app);
  }
  return {
    ...(appPath ? { appPath } : {}),
    ...(t.build ? { build: { command: t.build, cwd: co!.dir } } : {}),
  };
}

/** execute_run: live, guided run of the approved plan, persisted through DbRecorder. */
export async function runExecuteJob(d: JobDeps, runId: string, signal?: AbortSignal): Promise<RunStatus> {
  const { run, repo, config } = await load(d, runId);
  if (run.status !== 'queued') {
    d.log.info({ runId, status: run.status }, 'execute_run skipped');
    return run.status;
  }
  const planRow = await latestPlan(d.db, runId);
  if (!planRow || !run.previewUrl) {
    await setRunStatus(d.db, runId, 'failed', { error: 'No approved plan or preview URL' });
    return 'failed';
  }
  const plan = planRow.plan as Plan;
  let ai: RunLlm;
  try {
    ai = await runLlm(d, repo);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await setRunStatus(d.db, runId, 'failed', { error: msg });
    await syncCheck(d, run, repo, 'failed', msg);
    return 'failed';
  }
  const secrets = await loadRepoSecrets(d.db, repo.id, d.secretsKey);

  let co: Checkout | null = null;
  let setupScriptPath: string | undefined;
  if (config.auth.setupScript) {
    if (!repo.trusted) {
      d.log.warn({ runId }, 'setup script ignored: repository is not trusted');
      const warning =
        '`auth.setupScript` was not run: this repository is not marked trusted in AI Visual Reviewer settings. Scenarios run without the login setup.';
      await updateRun(d.db, runId, {
        meta: { ...run.meta, warnings: [...(run.meta.warnings ?? []), warning] },
      });
      await syncCheck(d, run, repo, 'running', `⚠️ ${warning}`);
    } else if (d.allowSetupScripts === false) {
      d.log.warn({ runId }, 'setup script ignored: disabled on this server');
      const warning =
        '`auth.setupScript` was not run: setup scripts are disabled on this server (ALLOW_SETUP_SCRIPTS). Scenarios run without the login setup.';
      await updateRun(d.db, runId, {
        meta: { ...run.meta, warnings: [...(run.meta.warnings ?? []), warning] },
      });
      await syncCheck(d, run, repo, 'running', `⚠️ ${warning}`);
    } else {
      co = await checkout({
        ...(await repoAccess(d, repo)),
        headSha: run.headSha,
        baseBranch: config.app.baseBranch,
      });
      setupScriptPath = resolveInside(co.dir, config.auth.setupScript);
    }
  }

  // Phase 10: app targets build in the checkout and install the result on a local device.
  let app: { appPath?: string; build?: { command: string; cwd: string } };
  try {
    app = await prepareAppTarget(d, run, repo, config, co, (c) => (co = c));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await setRunStatus(d.db, runId, 'failed', { error: msg });
    await syncCheck(d, run, repo, 'failed', msg);
    await co?.dispose();
    return 'failed';
  }

  const uploads = new UploadQueue(4, (e) => d.log.warn({ err: e, runId }, 'upload failed'));
  const recorder = new DbRecorder(d.db, runId, d.storage, uploads);
  const token = signJwt({ kind: 'worker', runId }, d.workerSecret, WORKER_TOKEN_TTL_SEC);
  let dispose: (() => Promise<void>) | null = null;
  const heartbeat = setInterval(() => void recorder.heartbeat().catch(() => {}), 15_000);

  await setRunStatus(d.db, runId, 'running');
  await syncCheck(d, run, repo, 'running');
  // DB status follows the controller (running ⇄ paused) so the runs list stays truthful.
  const statusSink: RunSink = {
    send: (m) => {
      if (m.type === 'run.status' && (m.status === 'running' || m.status === 'paused'))
        void setRunStatus(d.db, runId, m.status).catch(() => {});
    },
  };
  try {
    const result = await executeRun({
      runId,
      config,
      plan,
      previewUrl: run.previewUrl,
      recorder,
      llm: ai.llm,
      model: ai.executorModel,
      headless: d.headless,
      secrets,
      ...(setupScriptPath ? { setupScriptPath } : {}),
      ...app,
      serverFeatures: ai.serverFeatures,
      ...(d.netGuard ? { netGuard: d.netGuard } : {}),
      sinks: [statusSink],
      ...(run.meta.fromFeatureId ? { fromFeatureId: run.meta.fromFeatureId } : {}),
      ...(signal ? { signal } : {}),
      onController: async (ctl, session) => {
        ({ dispose } = await wireLive(ctl, session, {
          orchestratorUrl: d.orchestratorUrl,
          token,
          log: (m) => d.log.info({ runId }, m),
        }));
      },
    });
    await recorder.flush();
    const final: RunStatus = result.end;
    await setRunStatus(d.db, runId, final, result.error ? { error: result.error.message } : {});
    if (final === 'awaiting_review')
      await publishRunSummary(d.db, d.gh, runId, {
        dashboardUrl: d.dashboardUrl,
        log: d.log,
        ...(d.gitAccess ? { gitAccess: d.gitAccess } : {}),
      });
    else await syncCheck(d, run, repo, final);
    return final;
  } catch (e) {
    // §5.26: never re-queued (execute_run has retryLimit 0: UI actions are not replayed automatically).
    const msg = `Worker error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
    await setRunStatus(d.db, runId, 'failed', { error: msg }).catch(() => {});
    await syncCheck(d, run, repo, 'failed', msg);
    throw e;
  } finally {
    clearInterval(heartbeat);
    await new Promise((r) => setTimeout(r, 300)); // let viewers receive the final messages
    await (dispose as (() => Promise<void>) | null)?.();
    await co?.dispose();
  }
}
