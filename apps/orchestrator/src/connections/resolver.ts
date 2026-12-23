// Phase 9.2: per-repo integration clients. Workspace repos use their own connections; legacy repos (no
// workspace) keep the server's env tokens. The env tokens back workspace repos only with
// PLATFORM_FALLBACK_CREDENTIALS=true.
import { resolveCredential, type Db, type RepoRow } from '@air/db';
import { ClickupClient, SlackClient, type Integrations } from '../review/integrations.ts';

export type IntegrationResolver = (repo: RepoRow) => Promise<Integrations>;

export function makeIntegrationResolver(d: {
  db: Db;
  secretsKey: string | undefined;
  fallback: Integrations;
  platformFallback: boolean;
  slackApiBase: string;
  clickupApiBase: string;
}): IntegrationResolver {
  return async (repo) => {
    if (!repo.workspaceId) return d.fallback;
    const q = { workspaceId: repo.workspaceId, repoId: repo.id };
    const [slack, clickup] = d.secretsKey
      ? await Promise.all([
          resolveCredential(d.db, d.secretsKey, { ...q, kind: 'slack' }),
          resolveCredential(d.db, d.secretsKey, { ...q, kind: 'clickup' }),
        ])
      : [null, null];
    return {
      slack: slack
        ? new SlackClient(slack.secret, d.slackApiBase)
        : d.platformFallback
          ? d.fallback.slack
          : null,
      clickup: clickup
        ? new ClickupClient(clickup.secret, d.clickupApiBase)
        : d.platformFallback
          ? d.fallback.clickup
          : null,
    };
  };
}
