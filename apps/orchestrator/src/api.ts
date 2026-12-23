import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  cancelOlderRuns,
  createRun,
  getRun,
  latestPlan,
  listFeatures,
  materializePlan,
  repoForApiToken,
  savePlan,
  setRunStatus,
  toFeatureView,
  type Db,
  type Queue,
} from '@air/db';
import {
  defaultConfig,
  estimateFeatureMinutes,
  extractTaskIds,
  JOB_NAMES,
  parseConfigObject,
  Plan,
  previewUrlDenied,
  scenariosOf,
  type AiReviewConfig,
} from '@air/shared';
import { startWithPreview, syncCheck, type TriggerDeps } from './github/triggers.ts';

/**
 * Public trigger API for CI systems without GitHub deployments (§5.14):
 * `POST /api/runs` with `Authorization: Bearer air_…` (a per-repo token).
 */
export async function publicApiRoutes(app: FastifyInstance, d: TriggerDeps) {
  const Body = z.object({
    owner: z.string().optional(),
    repo: z.string().optional(),
    branch: z.string().min(1).max(250),
    sha: z.string().regex(/^[0-9a-f]{7,64}$/i),
    previewUrl: z.url(),
    prNumber: z.number().int().positive().optional(),
    title: z.string().max(500).optional(),
    description: z.string().max(20_000).optional(),
  });
  app.post('/api/runs', async (req, reply) => {
    const auth = req.headers.authorization ?? '';
    const repo = auth.startsWith('Bearer ') ? await repoForApiToken(d.db, auth.slice(7)) : undefined;
    if (!repo) return reply.code(401).send({ error: 'invalid API token' });
    const b = Body.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid body', issues: b.error.issues });
    if ((b.data.owner && b.data.owner !== repo.owner) || (b.data.repo && b.data.repo !== repo.name)) {
      return reply.code(403).send({ error: 'token is for another repository' });
    }
    if (previewUrlDenied(b.data.previewUrl, d.denylist))
      return reply.code(422).send({ error: 'preview URL is denied' });
    const config: AiReviewConfig = repo.defaultConfig ? safeConfig(repo.defaultConfig) : defaultConfig();
    const run = await createRun(d.db, {
      repoId: repo.id,
      branch: b.data.branch,
      headSha: b.data.sha,
      prNumber: b.data.prNumber ?? null,
      trigger: 'api',
      config,
      status: 'pending_preview',
      meta: {
        ...(b.data.title ? { prTitle: b.data.title } : {}),
        ...(b.data.description ? { prBody: b.data.description } : {}),
        baseBranch: config.app.baseBranch,
        clickupTaskIds: extractTaskIds(
          [b.data.branch, b.data.title, b.data.description],
          config.report.clickup.taskIdPatterns,
        ),
      },
    });
    await cancelOlderRuns(d.db, repo.id, b.data.branch, run.id);
    await startWithPreview(d, run, b.data.previewUrl);
    return reply.code(201).send({ runId: run.id, url: `${d.dashboardUrl}/runs/${run.id}` });
  });
}

function safeConfig(raw: unknown): AiReviewConfig {
  try {
    return parseConfigObject(raw);
  } catch {
    return defaultConfig();
  }
}

/** Plan review endpoints, mounted under /internal (dashboard server only). */
export function planRoutes(
  internal: FastifyInstance,
  d: { db: Db; queue: Queue | null } & Pick<TriggerDeps, 'gh' | 'log'>,
) {
  const Params = z.object({ runId: z.uuid() });

  internal.get('/runs/:runId/plan', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const run = await getRun(d.db, p.data.runId);
    if (!run) return reply.code(404).send({ error: 'run not found' });
    const row = await latestPlan(d.db, run.id);
    if (!row) return { plan: null, version: 0, status: run.status };
    const plan = row.plan as Plan;
    return {
      plan,
      version: row.version,
      source: row.source,
      approvedBy: row.approvedBy,
      status: run.status,
      editable: run.status === 'awaiting_plan_approval',
      minutes: Object.fromEntries(
        plan.features.map((f) => [f.id, estimateFeatureMinutes(scenariosOf(plan, f.id))]),
      ),
      features: (await listFeatures(d.db, run.id)).map(toFeatureView),
    };
  });

  const PutBody = z.object({
    plan: z.unknown(),
    approve: z.boolean().default(false),
    login: z.string().min(1).max(100),
  });
  internal.put('/runs/:runId/plan', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = PutBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const run = await getRun(d.db, p.data.runId);
    if (!run) return reply.code(404).send({ error: 'run not found' });
    if (run.status !== 'awaiting_plan_approval')
      return reply.code(409).send({ error: `run is ${run.status}` });
    const plan = Plan.safeParse(b.data.plan);
    if (!plan.success) {
      return reply.code(422).send({
        error: 'invalid plan',
        issues: plan.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const saved = await savePlan(d.db, run.id, plan.data, 'human', b.data.approve ? b.data.login : undefined);
    if (b.data.approve) {
      await materializePlan(d.db, run.id, plan.data);
      await setRunStatus(d.db, run.id, 'queued');
      await d.queue?.send(JOB_NAMES.executeRun, { runId: run.id }, { singletonKey: run.id });
      await syncCheck(d, run.id, 'queued');
    }
    return { version: saved.version, status: b.data.approve ? 'queued' : run.status };
  });

  internal.post('/runs/:runId/abort', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const run = await getRun(d.db, p.data.runId);
    if (!run) return reply.code(404).send({ error: 'run not found' });
    if (['completed', 'failed', 'aborted'].includes(run.status))
      return reply.code(409).send({ error: `run is ${run.status}` });
    // Running runs are aborted by the worker via the hub; queued/planning ones end here.
    if (!['running', 'paused'].includes(run.status)) {
      await setRunStatus(d.db, run.id, 'aborted', { finishedAt: new Date(), error: 'aborted by a reviewer' });
      await syncCheck(d, run.id, 'aborted');
    }
    return { ok: true };
  });
}
