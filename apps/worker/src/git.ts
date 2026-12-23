import { resolveCredential, type Db } from '@air/db';
import { openGitAccess, type GitAccessResolver, type GithubApp } from '@air/github';

/** Per-repo git access for the worker: App installation, else the workspace/repo GitHub connection. */
export function makeGitAccess(d: {
  db: Db;
  gh: GithubApp | null;
  secretsKey: string;
  apiBase: string;
}): GitAccessResolver {
  return (repo) =>
    openGitAccess(
      d.gh,
      repo,
      async () =>
        repo.workspaceId
          ? ((
              await resolveCredential(d.db, d.secretsKey, {
                workspaceId: repo.workspaceId,
                repoId: repo.id,
                kind: 'github',
              })
            )?.secret ?? null)
          : null,
      d.apiBase,
    );
}
