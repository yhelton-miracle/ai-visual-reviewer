// Dev helper: runs the scripted demo plan against demo-target with the real DB + S3 recorder (no hub, no
// human), leaving a finished `awaiting_review` run for report / review UI work.
//   pnpm --filter @air/worker seed-demo [--bug]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  createDb,
  createRun,
  materializePlan,
  savePlan,
  setRunStatus,
  storageFromEnv,
  upsertRepo,
  UploadQueue,
} from '@air/db';
import { loadEnv, parseConfigObject, Plan } from '@air/shared';
import { LlmScript, ScriptedLlmClient } from './llm/scripted.ts';
import { DbRecorder } from './run/db-recorder.ts';
import { executeRun } from './run/execute.ts';
import type { RunController } from './run/controller.ts';

const env = loadEnv(
  z.object({
    DATABASE_URL: z.string(),
    S3_ENDPOINT: z.string(),
    S3_PUBLIC_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string(),
    S3_ACCESS_KEY: z.string(),
    S3_SECRET_KEY: z.string(),
    DEMO_TARGET_URL: z.string().default('http://localhost:5174'),
  }),
);
const fixture = (f: string) => fileURLToPath(new URL(`../fixtures/${f}`, import.meta.url));
const plan = Plan.parse(JSON.parse(readFileSync(fixture('demo-plan.json'), 'utf8')));
const script = LlmScript.parse(JSON.parse(readFileSync(fixture('demo-script.json'), 'utf8')));
const config = parseConfigObject({
  version: 1,
  review: { startMode: 'playing', stepDelayMs: 0, mode: 'continuous' },
});
const previewUrl = process.argv.includes('--bug') ? `${env.DEMO_TARGET_URL}/?bug=1` : env.DEMO_TARGET_URL;

const h = createDb(env.DATABASE_URL, { max: 3 });
const repo = await upsertRepo(h.db, { owner: 'local', name: 'notes-app' });
const run = await createRun(h.db, {
  repoId: repo.id,
  branch: 'feat/notes',
  headSha: 'd3m0c0ffee',
  previewUrl,
  trigger: 'manual',
  config,
  status: 'running',
  meta: { prTitle: 'Notes: create, edit, delete + settings' },
});
await setRunStatus(h.db, run.id, 'running');
await savePlan(h.db, run.id, plan, 'human', 'seed');
await materializePlan(h.db, run.id, plan);
const uploads = new UploadQueue(4, (e) => console.warn('upload failed', e));
const recorder = new DbRecorder(h.db, run.id, storageFromEnv(env), uploads);
let ctl: RunController | undefined;
const res = await executeRun({
  runId: run.id,
  config,
  plan,
  previewUrl,
  recorder,
  llm: new ScriptedLlmClient(script),
  model: 'claude-sonnet-5-5',
  headless: true,
  secrets: new Map([
    ['TEST_USER_EMAIL', 'demo@example.com'],
    ['TEST_USER_PASSWORD', 'demo1234'],
  ]),
  setupScriptPath: fixture('demo-auth.setup.ts'),
  serverFeatures: false,
  sinks: [
    {
      send: (msg) => {
        if (msg.type === 'gate.mode' && msg.mode === 'awaiting_approval') {
          const id = ctl?.gate.state.pending?.id;
          if (id) setTimeout(() => ctl?.gate.decide(id, true, 'seed'), 10);
        }
      },
    },
  ],
  onController: (c) => {
    ctl = c;
  },
});
await recorder.flush();
await setRunStatus(h.db, run.id, res.end, res.error ? { error: res.error.message } : {});
console.log(`${res.end}: http://localhost:5180/runs/${run.id}/report`);
await h.close();
process.exit(0);
