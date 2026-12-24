import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  deleteRepoSecret,
  getRepo,
  listRepos,
  listRepoSecretNames,
  listRuns,
  setRepoSecret,
  updateRepo,
  type Db,
} from '@air/db';
import { AiReviewConfig, parseConfigObject } from '@air/shared';
import type { Integrations } from './integrations.ts';
import type { IntegrationResolver } from '../connections/resolver.ts';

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
    return {
      ok: false,
      configured: false,
      detail: 'Slack is not connected (workspace Connections, or SLACK_BOT_TOKEN on the server).',
    };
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
    return {
      ok: false,
      configured: false,
      detail: 'ClickUp is not connected (workspace Connections, or CLICKUP_API_TOKEN on the server).',
    };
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
  d: {
    db: Db;
    integrations: Integrations;
    resolveIntegrations?: IntegrationResolver;
    githubAvailable: boolean;
    /** Encrypts repo secret values at rest; without it the secrets endpoints answer 503. */
    secretsKey?: string | undefined;
    log?: { info(o: object, m?: string): void };
  },
) {
  internal.get('/repos', async () =>
    (await listRepos(d.db)).map((r) => ({
      id: r.id,
      fullName: `${r.owner}/${r.name}`,
      installed: !!r.installationId,
      trusted: r.trusted,
      workspaceId: r.workspaceId,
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
      workspaceId: repo.workspaceId,
      setupScript: cfg.auth.setupScript ?? null,
      // Names only: values are write-only and never leave the orchestrator/worker (§5.25).
      secrets: await listRepoSecretNames(d.db, repo.id),
      expectedSecrets: cfg.auth.secrets,
      report: cfg.report,
      review: cfg.review,
      // Phase 10: the platform saved for this repository (used when the commit has no .ai-review.yml).
      target: parseConfigObject(repo.defaultConfig ?? { version: 1 }).target,
      server: { github: d.githubAvailable, slack: !!d.integrations.slack, clickup: !!d.integrations.clickup },
    };
  });

  internal.post('/repos/:repoId/integrations/test', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const repo = await getRepo(d.db, p.data.repoId);
    if (!repo) return reply.code(404).send({ error: 'repo not found' });
    const cfg = await effectiveConfig(d.db, repo.id, repo.defaultConfig);
    const integrations = d.resolveIntegrations ? await d.resolveIntegrations(repo) : d.integrations;
    const [slack, clickup] = await Promise.all([
      testSlack(integrations, cfg.report.slack.channel),
      testClickup(integrations, cfg.report.clickup.workspaceId),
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

  // ── trust & secrets (admin-only; the dashboard checks the user's repo permission) ─────────────
  const Login = z.object({ login: z.string().min(1).max(100) });
  internal.patch('/repos/:repoId', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Login.extend({ trusted: z.boolean() }).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    if (!(await getRepo(d.db, p.data.repoId))) return reply.code(404).send({ error: 'repo not found' });
    const repo = await updateRepo(d.db, p.data.repoId, { trusted: b.data.trusted });
    d.log?.info({ repoId: repo.id, trusted: repo.trusted, by: b.data.login }, 'repository trust changed');
    return { trusted: repo.trusted };
  });

  /** Phase 10: what this repository is tested on (web, or a native app), kept in its default config. */
  internal.put('/repos/:repoId/target', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Login.extend({ target: AiReviewConfig.shape.target }).safeParse(req.body);
    if (!p.success || !b.success)
      return reply.code(400).send({ error: b.error?.issues[0]?.message ?? 'invalid request' });
    const repo = await getRepo(d.db, p.data.repoId);
    if (!repo) return reply.code(404).send({ error: 'repo not found' });
    const base = (repo.defaultConfig as Record<string, unknown> | null) ?? { version: 1 };
    const next = parseConfigObject({ ...base, target: b.data.target });
    await updateRepo(d.db, repo.id, { defaultConfig: { ...base, target: next.target } });
    d.log?.info(
      { repoId: repo.id, platform: next.target.platform, by: b.data.login },
      'repository target changed',
    );
    return { target: next.target };
  });

  const SecretParams = Params.extend({ name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) });
  internal.put('/repos/:repoId/secrets/:name', async (req, reply) => {
    const p = SecretParams.safeParse(req.params);
    const b = Login.extend({ value: z.string().min(1).max(4096) }).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    if (!d.secretsKey) return reply.code(503).send({ error: 'SECRETS_ENCRYPTION_KEY is not configured' });
    if (!(await getRepo(d.db, p.data.repoId))) return reply.code(404).send({ error: 'repo not found' });
    await setRepoSecret(d.db, p.data.repoId, p.data.name, b.data.value, d.secretsKey);
    d.log?.info({ repoId: p.data.repoId, secret: p.data.name, by: b.data.login }, 'repository secret set');
    return { secrets: await listRepoSecretNames(d.db, p.data.repoId) };
  });

  internal.delete('/repos/:repoId/secrets/:name', async (req, reply) => {
    const p = SecretParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid request' });
    await deleteRepoSecret(d.db, p.data.repoId, p.data.name);
    return { secrets: await listRepoSecretNames(d.db, p.data.repoId) };
  });
}
