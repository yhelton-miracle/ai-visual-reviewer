import { openGitAccess, type GitAccess, type GitAccessResolver, type GithubApp } from '@air/github';

/** Uses the configured resolver, else the App installation only (tests, legacy wiring). */
export function accessFor(
  d: { gh: GithubApp | null; gitAccess?: GitAccessResolver | undefined },
  repo: { id: string; installationId: number | null; workspaceId: string | null },
): Promise<GitAccess | null> {
  return d.gitAccess ? d.gitAccess(repo) : openGitAccess(d.gh, repo, async () => null);
}
