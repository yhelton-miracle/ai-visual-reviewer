import { createDb, runMigrations } from '@air/db';
import { loadEnv, OrchestratorEnv } from '@air/shared';
import { buildApp } from './app.ts';

const env = loadEnv(OrchestratorEnv);
await runMigrations(env.DATABASE_URL);
const handle = createDb(env.DATABASE_URL);
const { app } = await buildApp({ env, db: handle.db });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: env.PORT, host: env.HOST });
