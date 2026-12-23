import { resolveCredential, type Db } from '@air/db';
import { ghCliToken, openGitAccess, type GitAccessResolver, type GithubApp } from '@air/github';

/** Per-repo git access: App installation, else the workspace/repo GitHub connection (Phase 9.3). */
export function makeGitAccess(d: {
  db: Db;
  gh: GithubApp | null;
  secretsKey: string | undefined;
  apiBase: string | undefined;
  /** Phase 9.8: a `gh_cli` connection uses the GitHub CLI's signed-in account. */
  allowLocalCli?: boolean;
}): GitAccessResolver {
  return (repo) =>
    openGitAccess(
      d.gh,
      repo,
      async () => {
        if (!repo.workspaceId || !d.secretsKey) return null;
        const q = { workspaceId: repo.workspaceId, repoId: repo.id };
        const pat = await resolveCredential(d.db, d.secretsKey, { ...q, kind: 'github' });
        if (pat) return pat.secret;
        if (!d.allowLocalCli) return null;
        // Phase 9.8: no token stored; borrow the gh CLI's signed-in account on this machine.
        const local = await resolveCredential(d.db, d.secretsKey, { ...q, kind: 'gh_cli' });
        return local ? ghCliToken() : null;
      },
      d.apiBase,
    );
}
