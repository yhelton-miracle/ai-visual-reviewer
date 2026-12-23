import { COMMENT_MARKER, reportStatus, upsertMarkerComment, type GitAccess } from '@air/github';
import { toGithubMarkdown } from '@air/shared';
import { IntegrationError } from '../http.ts';
import type { DeliverInput, DeliverResult } from './types.ts';

type Conclusion = 'success' | 'failure' | 'neutral';
export const finalConclusion = (r: DeliverInput['report']): Conclusion =>
  r.result === 'changes_requested' ? 'failure' : r.result === 'approved' ? 'success' : 'neutral';

function wrap(e: unknown): never {
  const status = (e as { status?: number }).status ?? null;
  const msg = e instanceof Error ? e.message : String(e);
  throw new IntegrationError(`GitHub: ${msg}`, status === null || status === 429 || status >= 500, status);
}

/** PR comment (upserted), PR review (new review; the previous one is dismissed) or a commit comment (§5.24). */
export async function deliverGithub(access: GitAccess | null, d: DeliverInput): Promise<DeliverResult> {
  if (!access)
    throw new IntegrationError(
      'GitHub is not connected for this repository (install the GitHub App or add a GitHub connection).',
      false,
    );
  const octo = access.octo;
  const owner = d.repo.owner;
  const repo = d.repo.name;
  const body = toGithubMarkdown(d.report);
  let result: DeliverResult;
  try {
    if (d.run.prNumber && d.cfg.report.github.mode === 'review') {
      const prev = d.previous.externalData.reviewId;
      const event = d.report.result === 'changes_requested' ? 'REQUEST_CHANGES' : 'COMMENT';
      const res = await octo.rest.pulls.createReview({
        owner,
        repo,
        pull_number: d.run.prNumber,
        body,
        event,
      });
      if (prev) {
        // Only APPROVE/REQUEST_CHANGES reviews can be dismissed; a COMMENT review just stays as history.
        await octo.rest.pulls
          .dismissReview({
            owner,
            repo,
            pull_number: d.run.prNumber,
            review_id: prev,
            message: `Superseded by review revision ${d.report.version}.`,
          })
          .catch(() => undefined);
      }
      result = {
        externalId: String(res.data.id),
        externalUrl: res.data.html_url,
        externalData: { reviewId: res.data.id },
      };
    } else if (d.run.prNumber) {
      const c = await upsertMarkerComment(octo, { owner, repo, issueNumber: d.run.prNumber, body });
      result = { externalId: String(c.id), externalUrl: c.url, externalData: { commentId: String(c.id) } };
    } else {
      const prevId = d.previous.externalData.commentId;
      const res = prevId
        ? await octo.rest.repos.updateCommitComment({ owner, repo, comment_id: Number(prevId), body })
        : await octo.rest.repos.createCommitComment({
            owner,
            repo,
            commit_sha: d.run.headSha,
            body: body.includes(COMMENT_MARKER) ? body : `${COMMENT_MARKER}\n${body}`,
          });
      result = {
        externalId: String(res.data.id),
        externalUrl: res.data.html_url,
        externalData: { commentId: String(res.data.id) },
      };
    }
    if (d.run.checkRunId || access.via === 'token') {
      const conclusion = finalConclusion(d.report);
      await reportStatus(access, {
        owner,
        repo,
        sha: d.run.headSha,
        runId: d.run.id,
        checkRunId: d.run.checkRunId,
        status: 'completed',
        detailsUrl: d.report.reviewUrl,
        summary: body,
        conclusion,
        title:
          conclusion === 'failure'
            ? 'Changes requested'
            : conclusion === 'success'
              ? 'Approved by reviewer'
              : 'Nothing was tested',
      });
    }
  } catch (e) {
    if (e instanceof IntegrationError) throw e;
    wrap(e);
  }
  return result;
}
