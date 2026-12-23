// Worker process (§4): consumes plan_run and execute_run from pg-boss, one job at a time per process.
import { createServer } from 'node:http';
import pino from 'pino';
import { createDb, startQueue } from '@air/db';
import { GithubApp } from '@air/github';
import { JOB_NAMES, loadEnv, RunJob, WorkerEnv } from '@air/shared';
import { AnthropicLlmClient } from './llm/anthropic.ts';
import { ScriptedLlmClient } from './llm/scripted.ts';
import { runExecuteJob, runPlanJob, type JobDeps } from './jobs.ts';
import { Storage } from './storage.ts';

const env = loadEnv(WorkerEnv);
const log = pino({ level: env.LOG_LEVEL, name: 'worker' });
const handle = createDb(env.DATABASE_URL, { max: 5 });
const queue = await startQueue(env.DATABASE_URL, (e) => log.error({ err: e }, 'queue error'));
const llm = env.LLM_SCRIPT
  ? await ScriptedLlmClient.fromFile(env.LLM_SCRIPT)
  : new AnthropicLlmClient(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {});
if (env.LLM_SCRIPT) log.warn({ script: env.LLM_SCRIPT }, 'using a scripted LLM');

const deps: JobDeps = {
  db: handle.db,
  gh: GithubApp.fromEnv(env),
  storage: new Storage({
    endpoint: env.S3_ENDPOINT,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKey: env.S3_ACCESS_KEY,
    secretKey: env.S3_SECRET_KEY,
  }),
  llm,
  plannerModel: env.PLANNER_MODEL,
  executorModel: env.EXECUTOR_MODEL,
  serverFeatures: !env.LLM_SCRIPT,
  orchestratorUrl: env.ORCHESTRATOR_URL,
  workerSecret: env.WORKER_SHARED_SECRET,
  secretsKey: env.SECRETS_ENCRYPTION_KEY,
  headless: env.HEADLESS ?? true,
  dashboardUrl: env.DASHBOARD_URL,
  githubApiBase: env.GITHUB_API_BASE,
  enqueue: (name, data) =>
    queue.send(name as typeof JOB_NAMES.executeRun, data, { singletonKey: data.runId }),
  log,
};

let current: { job: string; runId: string; since: number } | null = null;
const wrap =
  (name: string, fn: (runId: string, signal: AbortSignal) => Promise<unknown>) =>
  async (data: unknown, signal: AbortSignal) => {
    const { runId } = RunJob.parse(data);
    current = { job: name, runId, since: Date.now() };
    log.info({ runId }, `${name} started`);
    try {
      await fn(runId, signal);
    } catch (e) {
      log.error({ err: e, runId }, `${name} failed`);
    } finally {
      current = null;
    }
  };
await queue.work(
  JOB_NAMES.planRun,
  wrap('plan_run', (id, s) => runPlanJob(deps, id, s)),
);
await queue.work(
  JOB_NAMES.executeRun,
  wrap('execute_run', (id, s) => runExecuteJob(deps, id, s)),
);

const health = createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(req.url === '/health' ? { ok: true, busy: current } : { error: 'not found' }));
});
health.listen(env.WORKER_PORT, () => log.info({ port: env.WORKER_PORT }, 'worker ready'));

const shutdown = async (signal: string) => {
  log.info({ signal }, 'shutting down');
  health.close();
  await queue.stop();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
