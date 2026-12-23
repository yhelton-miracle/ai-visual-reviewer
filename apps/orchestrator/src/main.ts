import { createDb, runMigrations, startQueue, storageFromEnv } from '@air/db';
import { GithubApp } from '@air/github';
import { loadEnv, OrchestratorEnv } from '@air/shared';
import { buildApp } from './app.ts';

const env = loadEnv(OrchestratorEnv);
await runMigrations(env.DATABASE_URL);
const handle = createDb(env.DATABASE_URL);
const queue = await startQueue(env.DATABASE_URL);
const gh = GithubApp.fromEnv(env);
const { app } = await buildApp({ env, db: handle.db, queue, gh, storage: storageFromEnv(env) });
if (!gh) app.log.warn('GitHub App not configured: webhooks are disabled (POST /api/runs still works)');

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await queue.stop();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: env.PORT, host: env.HOST });
