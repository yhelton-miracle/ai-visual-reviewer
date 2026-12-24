import {
  getRepo,
  getRun,
  listFeatures,
  listFeedback,
  type Db,
  type FeatureRow,
  type FeedbackRow,
} from '@air/db';
import {
  Checklist,
  reviewResult,
  type AiReviewConfig,
  type ClickupTaskInfo,
  type Destinations,
  type FeatureOutcome,
  type ReviewItem,
  type ReviewReport,
  type SubmitIssue,
} from '@air/shared';
import type { Integrations } from './integrations.ts';
import type { IntegrationResolver } from '../connections/resolver.ts';
import type { GitAccessResolver } from '@air/github';

export interface ReviewContext {
  db: Db;
  dashboardUrl: string;
  /** Server-wide clients (env tokens): legacy repos, and the fallback when no resolver is given. */
  integrations: Integrations;
  /** Phase 9.2: per-repo clients from workspace connections. */
  resolveIntegrations?: IntegrationResolver;
  githubAvailable: boolean;
  /** Phase 9.3: App installation or a GitHub connection. */
  gitAccess?: GitAccessResolver;
}

const TESTED = new Set(['testing', 'reviewing', 'done']);

/** Outcome as submitted: features that never ran are "not tested" whatever was set. */
export function effectiveOutcome(f: Pick<FeatureRow, 'status' | 'outcome'>): FeatureOutcome {
  if (!TESTED.has(f.status)) return 'not_tested';
  return f.outcome ?? 'not_tested';
}

function toItem(f: FeedbackRow, dashboardUrl: string): ReviewItem {
  return {
    id: f.id,
    kind: f.kind,
    severity: f.severity,
    body: f.body,
    checklistItem: f.checklistItem,
    screenshotUrl: f.screenshotKey ? `${dashboardUrl}/runs/${f.runId}/feedback/${f.id}/screenshot` : null,
    source: f.source,
    author: f.author,
  };
}

export async function loadRun(db: Db, runId: string) {
  const run = await getRun(db, runId);
  const repo = run && (await getRepo(db, run.repoId));
  if (!run || !repo) return null;
  return { run, repo, cfg: run.config as AiReviewConfig };
}

/** Builds the snapshot that gets stored and rendered (§5.24). Only accepted feedback is included. */
export async function buildReviewReport(
  ctx: Pick<ReviewContext, 'db' | 'dashboardUrl'>,
  runId: string,
  o: { reviewer: string; overallComment: string | null; version: number; submittedAt?: Date },
): Promise<ReviewReport | null> {
  const loaded = await loadRun(ctx.db, runId);
  if (!loaded) return null;
  const { run, repo } = loaded;
  const [features, feedback] = await Promise.all([listFeatures(ctx.db, runId), listFeedback(ctx.db, runId)]);
  const accepted = feedback.filter((f) => f.state === 'accepted');
  const featureIds = new Set(features.map((f) => f.id));
  const base = ctx.dashboardUrl;
  return {
    version: o.version,
    run: {
      id: run.id,
      repo: `${repo.owner}/${repo.name}`,
      branch: run.branch,
      headSha: run.headSha,
      prNumber: run.prNumber,
      prTitle: run.meta.prTitle ?? null,
      prUrl: run.prNumber ? `https://github.com/${repo.owner}/${repo.name}/pull/${run.prNumber}` : null,
    },
    reviewer: o.reviewer,
    submittedAt: (o.submittedAt ?? new Date()).toISOString(),
    overallComment: o.overallComment?.trim() || null,
    result: reviewResult(features.map((f) => ({ outcome: effectiveOutcome(f) }))),
    reviewUrl: `${base}/runs/${run.id}/review`,
    features: [...features]
      .sort((a, b) => a.ord - b.ord)
      .map((f) => ({
        id: f.id,
        title: f.title,
        status: f.status,
        outcome: effectiveOutcome(f),
        attempts: f.attempts,
        checklist: Checklist.parse(f.checklist).map((c) => ({ item: c.item, state: c.state })),
        clickupTaskIds: f.clickupTaskIds,
        skipReason: f.skipReason,
        items: accepted.filter((x) => x.featureId === f.id).map((x) => toItem(x, base)),
        evidenceUrl: `${base}/runs/${run.id}/report#feature-${f.id}`,
      })),
    general: accepted.filter((x) => !x.featureId || !featureIds.has(x.featureId)).map((x) => toItem(x, base)),
  };
}

/** Run states whose review can be submitted (the submit route refuses the rest with 409). */
export const SUBMITTABLE = new Set(['awaiting_review', 'completed']);

/** Why the review can't be submitted yet (§5.24). */
export async function submitIssues(db: Db, runId: string, runStatus?: string): Promise<SubmitIssue[]> {
  const [features, feedback] = await Promise.all([listFeatures(db, runId), listFeedback(db, runId)]);
  const issues: SubmitIssue[] = [];
  if (runStatus && !SUBMITTABLE.has(runStatus)) {
    issues.push({
      code: 'run_active',
      message: ['running', 'paused'].includes(runStatus)
        ? 'Testing is still running. On the run page, choose “Go to final review” to finish it first.'
        : `This run is ${runStatus.replaceAll('_', ' ')}, so its review can't be submitted.`,
      featureId: null,
    });
  }
  for (const f of features) {
    if (TESTED.has(f.status) && !f.outcome) {
      issues.push({ code: 'missing_outcome', message: `“${f.title}” needs an outcome.`, featureId: f.id });
    }
  }
  const drafts = feedback.filter((x) => x.state === 'draft');
  if (drafts.length) {
    issues.push({
      code: 'draft_suggestions',
      message: `${drafts.length} AI suggestion${drafts.length === 1 ? '' : 's'} still need${drafts.length === 1 ? 's' : ''} to be accepted or dismissed.`,
      featureId: drafts[0]?.featureId ?? null,
    });
  }
  return issues;
}

/** All ClickUp tasks for the run: feature-mapped tasks plus run-level ones (which receive every feature). */
export function clickupTargets(
  features: Pick<FeatureRow, 'id' | 'clickupTaskIds'>[],
  runTaskIds: string[],
): { taskId: string; featureIds: string[] }[] {
  const map = new Map<string, Set<string>>();
  for (const f of features)
    for (const t of f.clickupTaskIds) (map.get(t) ?? map.set(t, new Set()).get(t)!).add(f.id);
  for (const t of runTaskIds) if (!map.has(t)) map.set(t, new Set());
  return [...map].map(([taskId, ids]) => ({ taskId, featureIds: [...ids] }));
}

/** Resolves each destination for the panel; checks ClickUp tasks and the Slack channel against their APIs. */
export async function resolveDestinations(ctx: ReviewContext, runId: string): Promise<Destinations | null> {
  const loaded = await loadRun(ctx.db, runId);
  if (!loaded) return null;
  const { run, repo, cfg } = loaded;
  const features = await listFeatures(ctx.db, runId);
  const integrations = ctx.resolveIntegrations ? await ctx.resolveIntegrations(repo) : ctx.integrations;
  const where = repo.workspaceId ? 'Add one in workspace settings → Connections.' : 'Set it on the server.';

  // GitHub
  const ghWarnings: string[] = [];
  const ghConnected =
    (ctx.githubAvailable && !!repo.installationId) ||
    (!!ctx.gitAccess && !!(await ctx.gitAccess(repo).catch(() => null)));
  if (!ghConnected)
    ghWarnings.push('GitHub is not connected (install the GitHub App or add a GitHub connection).');
  // Phase 9.8 quiet runs ("Report to GitHub" off) never write to GitHub, so the destination is locked off.
  const quiet = run.meta.quiet === true;
  const ghAvailable = cfg.report.github.enabled && ghConnected && !quiet;
  const ghLabel = run.prNumber
    ? `PR #${run.prNumber}${cfg.report.github.mode === 'review' ? ' (as a review)' : ''}`
    : `No PR — will comment on commit ${run.headSha.slice(0, 7)}`;

  // ClickUp
  const cu = cfg.report.clickup;
  const targets = clickupTargets(features, run.meta.clickupTaskIds ?? []);
  const cuWarnings: string[] = [];
  let tasks: ClickupTaskInfo[] = targets.map((t) => ({
    id: t.taskId,
    ok: false,
    name: null,
    status: null,
    url: null,
    error: null,
    featureIds: t.featureIds,
  }));
  if (!integrations.clickup) cuWarnings.push(`ClickUp is not connected. ${where}`);
  else if (cu.enabled) {
    tasks = await Promise.all(
      tasks.map(async (t) => {
        try {
          const r = await integrations.clickup!.task(t.id, cu.workspaceId);
          return { ...t, ok: true, name: r.name, status: r.status?.status ?? null, url: r.url };
        } catch (e) {
          return { ...t, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }
  if (!tasks.length) cuWarnings.push('No ClickUp task is linked. Add task IDs to features to post there.');
  const bad = tasks.filter((t) => t.error);
  if (bad.length)
    cuWarnings.push(
      `${bad.length} task${bad.length === 1 ? '' : 's'} could not be found: ${bad.map((t) => t.id).join(', ')}`,
    );
  const cuAvailable = cu.enabled && !!integrations.clickup;

  // Slack
  const sl = cfg.report.slack;
  const slWarnings: string[] = [];
  let label = sl.channel ?? 'No channel configured';
  let channelId: string | null = null;
  if (!integrations.slack) slWarnings.push(`Slack is not connected. ${where}`);
  if (!sl.channel) slWarnings.push('Set report.slack.channel in .ai-review.yml.');
  else if (integrations.slack && sl.enabled) {
    if (/^[CG][A-Z0-9]{6,}$/.test(sl.channel)) {
      try {
        const info = await integrations.slack.channelInfo(sl.channel);
        label = `#${info.name}`;
        channelId = info.id;
        if (info.is_member === false)
          slWarnings.push(`The bot is not a member of #${info.name}. Invite it with /invite.`);
      } catch (e) {
        slWarnings.push(e instanceof Error ? e.message : String(e));
      }
    } else {
      slWarnings.push('Use the channel ID (e.g. C0123456789) so membership can be verified.');
    }
  }
  const slAvailable = sl.enabled && !!integrations.slack && !!sl.channel;

  return {
    github: {
      target: 'github',
      available: ghAvailable,
      enabled: ghAvailable,
      label: ghLabel,
      warnings: quiet
        ? ['Off for this run: it was started with “Report to GitHub” off.']
        : cfg.report.github.enabled
          ? ghWarnings
          : ['Disabled in .ai-review.yml.'],
    },
    clickup: {
      target: 'clickup',
      available: cuAvailable,
      enabled: cuAvailable && tasks.some((t) => t.ok),
      label: tasks.length ? `${tasks.length} task${tasks.length === 1 ? '' : 's'}` : 'No tasks',
      warnings: cu.enabled ? cuWarnings : ['Disabled in .ai-review.yml.'],
      tasks,
    },
    slack: {
      target: 'slack',
      available: slAvailable,
      enabled: slAvailable,
      label,
      warnings: sl.enabled ? slWarnings : ['Disabled in .ai-review.yml.'],
      channelId,
    },
  };
}
