import { getRepo, getRun, latestSubmission, listFeatures, listScenarios, type Db } from '@air/db';
import { checkConclusion, latestAttempts, type AiReviewConfig } from '@air/shared';
import { renderRunSummary, upsertMarkerComment, type GithubApp } from './index.ts';
import { openGitAccess, reportStatus, type GitAccessResolver } from './provider.ts';

/**
 * Mirrors a run's verdicts on GitHub (§5.20): check-run summary + conclusion and, when a PR exists, the single
 * marker comment. From Phase 6 the submitted review takes over the comment (see submission pipeline); until a
 * submission exists this keeps the PR informed. Never throws: GitHub being down must not fail a run.
 */
export async function publishRunSummary(
  db: Db,
  gh: GithubApp | null,
  runId: string,
  opts: {
    dashboardUrl: string;
    comment?: boolean;
    log?: { warn(o: object, m?: string): void };
    /** Phase 9.3: App or GitHub connection per repo (defaults to the App only). */
    gitAccess?: GitAccessResolver;
  },
): Promise<void> {
  if (!gh && !opts.gitAccess) return;
  try {
    const run = await getRun(db, runId);
    const repo = run && (await getRepo(db, run.repoId));
    if (!run || !repo || run.meta.quiet) return;
    const access = opts.gitAccess
      ? await opts.gitAccess(repo)
      : await openGitAccess(gh, repo, async () => null);
    if (!access) return;
    // Once a review is submitted, the submission owns the check conclusion and the marker comment.
    if (await latestSubmission(db, runId)) return;
    const [features, scenarios] = await Promise.all([listFeatures(db, runId), listScenarios(db, runId)]);
    const featureTitle = new Map(features.map((f) => [f.id, f.title]));
    const latest = latestAttempts(scenarios).sort((a, b) => a.ord - b.ord);
    const reportUrl = `${opts.dashboardUrl}/runs/${runId}/report`;
    const conclusion = checkConclusion(latest);
    const humanDone = latest.length > 0 && latest.every((s) => s.humanVerdict);
    const summary = renderRunSummary({
      heading: 'AI visual review',
      intro:
        conclusion === 'neutral'
          ? 'The AI finished testing. A reviewer still needs to confirm the results.'
          : humanDone
            ? 'Results confirmed by a reviewer.'
            : 'The AI found problems that need a look.',
      reportUrl,
      scenarios: latest.map((s) => ({
        id: s.id,
        featureTitle: (s.featureId && featureTitle.get(s.featureId)) || '—',
        title: s.title,
        ai: s.aiVerdict?.verdict ?? null,
        human: s.humanVerdict,
      })),
    });
    const octo = access.octo;
    if ((run.checkRunId || access.via === 'token') && ['awaiting_review', 'completed'].includes(run.status)) {
      await reportStatus(access, {
        owner: repo.owner,
        repo: repo.name,
        sha: run.headSha,
        runId: run.id,
        checkRunId: run.checkRunId,
        status: run.status,
        detailsUrl: reportUrl,
        summary,
        conclusion,
        title:
          conclusion === 'neutral'
            ? 'Awaiting human review'
            : conclusion === 'success'
              ? 'All scenarios confirmed'
              : 'Problems found',
      });
    }
    const cfg = run.config as AiReviewConfig;
    if (opts.comment !== false && run.prNumber && cfg.report.github.enabled) {
      await upsertMarkerComment(octo, {
        owner: repo.owner,
        repo: repo.name,
        issueNumber: run.prNumber,
        body: summary,
      });
    }
  } catch (e) {
    opts.log?.warn({ err: e, runId }, 'publishing the run summary to GitHub failed');
  }
}
