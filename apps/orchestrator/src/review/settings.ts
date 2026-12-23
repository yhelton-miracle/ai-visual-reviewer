import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getRepo, listRepos, listRuns, type Db } from '@air/db';
import { parseConfigObject, type AiReviewConfig } from '@air/shared';
import type { Integrations } from './integrations.ts';

export interface IntegrationCheck {
  ok: boolean;
  configured: boolean;
  detail: string;
}

/** The config in effect for a repo: the latest run's config, else the repo default. */
async function effectiveConfig(db: Db, repoId: string, fallback: unknown): Promise<AiReviewConfig> {
  const [latest] = await listRuns(db, { repoId, limit: 1 });
  return latest ? (latest.run.config as AiReviewConfig) : parseConfigObject(fallback ?? { version: 1 });
}

export async function testSlack(i: Integrations, channel: string | undefined): Promise<IntegrationCheck> {
  if (!i.slack)
    return { ok: false, configured: false, detail: 'SLACK_BOT_TOKEN is not set on the orchestrator.' };
  try {
    const auth = await i.slack.authTest();
    if (!channel)
      return {
        ok: false,
        configured: true,
        detail: `Connected to ${auth.team ?? 'workspace'} as ${auth.user ?? 'bot'}, but no channel is configured.`,
      };
    const info = await i.slack.channelInfo(channel);
    if (info.is_member === false)
      return {
        ok: false,
        configured: true,
        detail: `The bot is not a member of #${info.name}. Run /invite in that channel.`,
      };
    return { ok: true, configured: true, detail: `Posting to #${info.name} in ${auth.team ?? 'workspace'}.` };
  } catch (e) {
    return { ok: false, configured: true, detail: e instanceof Error ? e.message : String(e) };
  }
}

export async function testClickup(
  i: Integrations,
  workspaceId: string | undefined,
): Promise<IntegrationCheck> {
  if (!i.clickup)
    return { ok: false, configured: false, detail: 'CLICKUP_API_TOKEN is not set on the orchestrator.' };
  try {
    const { teams } = await i.clickup.teams();
    if (!workspaceId)
      return {
        ok: false,
        configured: true,
        detail: `Token works (${teams.length} workspace${teams.length === 1 ? '' : 's'}), but report.clickup.workspaceId is not set.`,
      };
    const t = teams.find((x) => x.id === workspaceId);
    return t
      ? { ok: true, configured: true, detail: `Workspace “${t.name}” is reachable.` }
      : { ok: false, configured: true, detail: `The token has no access to workspace ${workspaceId}.` };
  } catch (e) {
    return { ok: false, configured: true, detail: e instanceof Error ? e.message : String(e) };
  }
}

/** Repo list + integration health (§5.24 settings page). Never returns token values. */
export function settingsRoutes(
  internal: FastifyInstance,
  d: { db: Db; integrations: Integrations; githubAvailable: boolean },
) {
  internal.get('/repos', async () =>
    (await listRepos(d.db)).map((r) => ({
      id: r.id,
      fullName: `${r.owner}/${r.name}`,
      installed: !!r.installationId,
      trusted: r.trusted,
    })),
  );

  const Params = z.object({ repoId: z.uuid() });
  internal.get('/repos/:repoId', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const repo = await getRepo(d.db, p.data.repoId);
    if (!repo) return reply.code(404).send({ error: 'repo not found' });
    const cfg = await effectiveConfig(d.db, repo.id, repo.defaultConfig);
    return {
      id: repo.id,
      fullName: `${repo.owner}/${repo.name}`,
      installed: !!repo.installationId,
      trusted: repo.trusted,
      report: cfg.report,
      review: cfg.review,
      server: { github: d.githubAvailable, slack: !!d.integrations.slack, clickup: !!d.integrations.clickup },
    };
  });

  internal.post('/repos/:repoId/integrations/test', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const repo = await getRepo(d.db, p.data.repoId);
    if (!repo) return reply.code(404).send({ error: 'repo not found' });
    const cfg = await effectiveConfig(d.db, repo.id, repo.defaultConfig);
    const [slack, clickup] = await Promise.all([
      testSlack(d.integrations, cfg.report.slack.channel),
      testClickup(d.integrations, cfg.report.clickup.workspaceId),
    ]);
    const github: IntegrationCheck = repo.installationId
      ? {
          ok: d.githubAvailable,
          configured: d.githubAvailable,
          detail: d.githubAvailable
            ? `App installed (installation ${repo.installationId}).`
            : 'GitHub App credentials are not set on the orchestrator.',
        }
      : {
          ok: false,
          configured: d.githubAvailable,
          detail: 'The GitHub App is not installed on this repository.',
        };
    return { github, slack, clickup };
  });
}
