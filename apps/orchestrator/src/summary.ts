import type { RepoRow, RunRow } from '@air/db';
import type { RunSummary } from '@air/shared';

export function toRunSummary(run: RunRow, repo: RepoRow): RunSummary {
  return {
    id: run.id,
    repo: `${repo.owner}/${repo.name}`,
    branch: run.branch,
    headSha: run.headSha,
    prNumber: run.prNumber,
    previewUrl: run.previewUrl,
    status: run.status,
    costUsd: run.costUsd,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    repoId: repo.id,
    workspaceId: repo.workspaceId,
    trigger: run.trigger,
    prTitle: run.meta.prTitle ?? null,
    createdBy: run.createdBy,
  };
}
