import { z } from 'zod';
import { createDb, runMigrations, startQueue, storageFromEnv } from '@air/db';
import { GithubApp } from '@air/github';
import { JOB_NAMES, loadEnv, OrchestratorEnv } from '@air/shared';
import { buildApp } from './app.ts';
import { deliverOne } from './review/deliver/index.ts';
import { integrationsFromEnv } from './review/integrations.ts';
import { makeIntegrationResolver } from './connections/resolver.ts';
import { makeGitAccess } from './connections/git.ts';
import { startReaper } from './reaper.ts';

const env = loadEnv(OrchestratorEnv);
await runMigrations(env.DATABASE_URL);
const handle = createDb(env.DATABASE_URL);
const queue = await startQueue(env.DATABASE_URL);
const gh = GithubApp.fromEnv(env);
const integrations = integrationsFromEnv(env);
const storage = storageFromEnv(env);
const gitAccess = makeGitAccess({
  db: handle.db,
  gh,
  secretsKey: env.SECRETS_ENCRYPTION_KEY,
  apiBase: env.GITHUB_API_BASE,
});
const resolveIntegrations = makeIntegrationResolver({
  db: handle.db,
  secretsKey: env.SECRETS_ENCRYPTION_KEY,
  fallback: integrations,
  platformFallback: env.PLATFORM_FALLBACK_CREDENTIALS === true,
  slackApiBase: env.SLACK_API_BASE,
  clickupApiBase: env.CLICKUP_API_BASE,
});
const { app, hub } = await buildApp({ env, db: handle.db, queue, gh, integrations, storage });
if (storage && env.ARTIFACT_RETENTION_DAYS > 0)
  storage
    .ensureRetention(env.ARTIFACT_RETENTION_DAYS)
    .then(() => app.log.info({ days: env.ARTIFACT_RETENTION_DAYS }, 'artifact retention applied'))
    .catch((e: unknown) =>
      app.log.warn({ err: e }, 'could not apply artifact retention (set a lifecycle rule manually)'),
    );
if (!gh) app.log.warn('GitHub App not configured: webhooks are disabled (POST /api/runs still works)');

// Review deliveries run in the orchestrator: it holds the Slack/ClickUp tokens (workers never see them).
const DeliverJob = z.object({ deliveryId: z.uuid() });
await queue.work(JOB_NAMES.deliverSubmission, async (data) => {
  const job = DeliverJob.parse(data);
  await deliverOne(
    {
      db: handle.db,
      gh,
      integrations,
      resolveIntegrations,
      broadcast: (runId, body) => hub.toViewers(runId, body),
      log: app.log,
    },
    job.deliveryId,
  );
});

const stopReaper = startReaper({
  db: handle.db,
  gh,
  gitAccess,
  dashboardUrl: env.DASHBOARD_URL,
  broadcast: (runId, body) => hub.toViewers(runId, body),
  log: app.log,
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  stopReaper();
  await app.close();
  await queue.stop();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: env.PORT, host: env.HOST });
