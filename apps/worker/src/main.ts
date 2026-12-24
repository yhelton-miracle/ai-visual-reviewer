// Worker process (§4): consumes plan_run, execute_run and generate_specs from pg-boss, one job at a time per process.
import { createServer } from 'node:http';
import pino from 'pino';
import { createDb, getRepo, ping, startQueue, storageFromEnv } from '@air/db';
import { GithubApp } from '@air/github';
import { allowedUnlessProduction, JOB_NAMES, loadEnv, RunJob, WorkerEnv } from '@air/shared';
import { NetGuard } from './browser/net-guard.ts';
import { AnthropicLlmClient } from './llm/anthropic.ts';
import { ScriptedLlmClient } from './llm/scripted.ts';
import { runExecuteJob, runPlanJob, type JobDeps } from './jobs.ts';
import { runSpecsJob } from './specgen/job.ts';
import { makeGitAccess } from './git.ts';
import { makeLlmResolver } from './llm/resolve.ts';

const env = loadEnv(WorkerEnv);
const log = pino({ level: env.LOG_LEVEL, name: 'worker' });
const handle = createDb(env.DATABASE_URL, { max: 5 });
const queue = await startQueue(env.DATABASE_URL, (e) => log.error({ err: e }, 'queue error'));
const llm = env.LLM_SCRIPT
  ? await ScriptedLlmClient.fromFile(env.LLM_SCRIPT)
  : new AnthropicLlmClient(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {});
if (env.LLM_SCRIPT) log.warn({ script: env.LLM_SCRIPT }, 'using a scripted LLM');

const gh = GithubApp.fromEnv(env);
const allowLocalCli = allowedUnlessProduction(env.ALLOW_LOCAL_CLI_PROVIDERS, env.NODE_ENV);
const deps: JobDeps = {
  db: handle.db,
  gh,
  gitAccess: makeGitAccess({
    db: handle.db,
    gh,
    secretsKey: env.SECRETS_ENCRYPTION_KEY,
    apiBase: env.GITHUB_API_BASE,
    allowLocalCli,
  }),
  storage: storageFromEnv(env),
  llm,
  plannerModel: env.PLANNER_MODEL,
  executorModel: env.EXECUTOR_MODEL,
  serverFeatures: !env.LLM_SCRIPT,
  allowSetupScripts: allowedUnlessProduction(env.ALLOW_SETUP_SCRIPTS, env.NODE_ENV),
  allowAppTargets: allowedUnlessProduction(env.ALLOW_APP_TARGETS, env.NODE_ENV),
  ...(allowedUnlessProduction(env.ALLOW_PRIVATE_PREVIEW_URLS, env.NODE_ENV)
    ? {}
    : { netGuard: new NetGuard() }),
  // A scripted LLM drives every run in dev/CI; otherwise each run uses its workspace's AI connection.
  ...(env.LLM_SCRIPT
    ? {}
    : {
        llmFor: makeLlmResolver({
          db: handle.db,
          secretsKey: env.SECRETS_ENCRYPTION_KEY,
          platform: {
            llm,
            plannerModel: env.PLANNER_MODEL,
            executorModel: env.EXECUTOR_MODEL,
            serverFeatures: true,
            provider: 'platform',
          },
          platformFallback: env.PLATFORM_FALLBACK_CREDENTIALS === true,
          allowLocalCli,
        }),
      }),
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

await queue.work(
  JOB_NAMES.generateSpecs,
  wrap('generate_specs', (id) =>
    runSpecsJob(deps, id, {
      // Dev-run repos have no checkout: let a local setup script stand in (never in production).
      ...(env.DEV_SETUP_SCRIPT && env.NODE_ENV !== 'production'
        ? {
            resolveSetup: async (run) => {
              const repo = await getRepo(deps.db, run.repoId);
              return repo?.owner === 'local' ? { path: env.DEV_SETUP_SCRIPT } : {};
            },
          }
        : {}),
    }),
  ),
);

// §5.26 probes: /healthz (process alive, current job), /readyz (Postgres reachable). /health is kept for compatibility.
const health = createServer((req, res) => {
  const send = (code: number, body: object) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const path = (req.url ?? '').split('?')[0];
  if (path === '/health' || path === '/healthz') return send(200, { ok: true, busy: current });
  if (path === '/readyz') return void ping(handle.db).then((ok) => send(ok ? 200 : 503, { ok, db: ok }));
  send(404, { error: 'not found' });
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
