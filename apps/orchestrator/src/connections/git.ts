import { resolveCredential, type Db } from '@air/db';
import { openGitAccess, type GitAccessResolver, type GithubApp } from '@air/github';

/** Per-repo git access: App installation, else the workspace/repo GitHub connection (Phase 9.3). */
export function makeGitAccess(d: {
  db: Db;
  gh: GithubApp | null;
  secretsKey: string | undefined;
  apiBase: string | undefined;
}): GitAccessResolver {
  return (repo) =>
    openGitAccess(
      d.gh,
      repo,
      async () =>
        repo.workspaceId && d.secretsKey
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
