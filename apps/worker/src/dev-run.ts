// Dashboard mode (§5.12 acceptance): run a plan against a URL and control it from the dashboard.
//
//   pnpm --filter @air/worker dev-run --url http://localhost:5174 --plan fixtures/demo-plan.json \
//     --scripted fixtures/demo-script.json --setup fixtures/demo-auth.setup.ts \
//     --secret TEST_USER_EMAIL=demo@example.com --secret TEST_USER_PASSWORD=demo1234
//
// Creates a run row (repo "local/dev-run"), connects to the orchestrator hub and waits (paused, or at the
// first feature briefing in guided mode) until someone presses Play / Start in the dashboard.
// --persist records features, scenarios, actions and artifacts to Postgres/S3 like the real worker, so
// feedback, the final review page and submission work end-to-end.
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  addRunUsage,
  createDb,
  createRun,
  savePlan,
  setRunStatus,
  storageFromEnv,
  UploadQueue,
  updateRun,
  upsertRepo,
} from '@air/db';
import { loadEnv, WorkerEnv } from '@air/shared';
import { signJwt, WORKER_TOKEN_TTL_SEC } from '@air/shared/jwt';
import { COMMON_OPTIONS, loadCommon } from './run/args.ts';
import { executeRun } from './run/execute.ts';
import { wireLive } from './run/live-wiring.ts';
import { DbRecorder } from './run/db-recorder.ts';
import { MemoryRecorder } from './run/recorder.ts';

const { values: args } = parseArgs({
  options: {
    ...COMMON_OPTIONS,
    headed: { type: 'boolean', default: false },
    playing: { type: 'boolean', default: false },
    persist: { type: 'boolean', default: false },
    repo: { type: 'string' },
    'clickup-task': { type: 'string', multiple: true },
  },
});
if (args.help || !args.url || !args.plan) {
  console.log(
    'usage: dev-run --url <url> --plan <plan.json> [--scripted <script.json>] [--setup <file>] [--secret K=V]… [--headed] [--playing] [--continuous] [--persist] [--repo owner/name] [--clickup-task ID]…',
  );
  process.exit(args.help ? 0 : 1);
}

const env = loadEnv(
  z.object({
    DATABASE_URL: z.string().url(),
    ORCHESTRATOR_URL: z.string().url(),
    WORKER_SHARED_SECRET: z.string().min(32),
    DASHBOARD_URL: z.string().url().default('http://localhost:5180'),
  }),
);
const loaded = loadCommon({ ...args, url: args.url, plan: args.plan });
loaded.config.review.startMode = args.playing ? 'playing' : 'paused';

const handle = createDb(env.DATABASE_URL, { max: 2 });
const [owner = 'local', name = 'dev-run'] = (args.repo ?? 'local/dev-run').split('/');
const repo = await upsertRepo(handle.db, { owner, name });
const run = await createRun(handle.db, {
  repoId: repo.id,
  branch: 'dev',
  headSha: 'dev0000',
  previewUrl: args.url,
  trigger: 'manual',
  config: loaded.config,
  status: 'running',
  meta: { prTitle: 'Notes: create, edit, delete + settings', clickupTaskIds: args['clickup-task'] ?? [] },
});
const uploads = args.persist ? new UploadQueue(4, (e) => console.warn('upload failed', e)) : null;
const recorder = args.persist
  ? new DbRecorder(handle.db, run.id, storageFromEnv(loadEnv(WorkerEnv)), uploads)
  : new MemoryRecorder(run.id);
if (args.persist) await savePlan(handle.db, run.id, loaded.plan, 'human', 'dev-run');
const token = signJwt({ kind: 'worker', runId: run.id }, env.WORKER_SHARED_SECRET, WORKER_TOKEN_TTL_SEC);
const log = (m: string) => console.log(`[dev-run] ${m}`);

let dispose: (() => Promise<void>) | null = null;
const abort = new AbortController();
process.on('SIGINT', () => abort.abort());
process.on('SIGTERM', () => abort.abort());

// Same liveness signal as the queue worker, so the orchestrator's stale-run reaper leaves us alone.
const heartbeat = setInterval(
  () => void updateRun(handle.db, run.id, { heartbeatAt: new Date() }).catch(() => {}),
  15_000,
);
log(`run ${run.id}`);
log(`open ${env.DASHBOARD_URL}/runs/${run.id}`);
const result = await executeRun({
  runId: run.id,
  config: loaded.config,
  plan: loaded.plan,
  previewUrl: args.url,
  recorder,
  llm: loaded.llm,
  model: loaded.model,
  headless: !args.headed,
  secrets: loaded.secrets,
  ...(loaded.setupScriptPath ? { setupScriptPath: loaded.setupScriptPath } : {}),
  serverFeatures: !loaded.scripted,
  signal: abort.signal,
  onController: async (ctl, session) => {
    ctl.onCommand = (actor, msg) => log(`${actor}: ${msg.type === 'control' ? msg.cmd : msg.type}`);
    ({ dispose } = await wireLive(ctl, session, { orchestratorUrl: env.ORCHESTRATOR_URL, token, log }));
  },
});

clearInterval(heartbeat);
if (recorder instanceof DbRecorder) await recorder.flush();
await setRunStatus(handle.db, run.id, result.end, result.error ? { error: result.error.message } : {});
if (recorder instanceof MemoryRecorder && recorder.cost)
  await addRunUsage(handle.db, run.id, 0, 0, recorder.cost);
log(`finished: ${result.end}${result.error ? ` (${result.error.message})` : ''}`);
// keep the hub connection a moment so viewers receive the final messages
await new Promise((r) => setTimeout(r, 500));
await (dispose as (() => Promise<void>) | null)?.();
await handle.close();
process.exit(0);
