import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  appendEvent,
  getRun,
  listFeatures,
  listGeneratedSpecs,
  listScenarios,
  updateRun,
  type Db,
  type Queue,
} from '@air/db';
import { eligibleForSpecs, JOB_NAMES, type SpecsView } from '@air/shared';

export interface SpecsRouteDeps {
  db: Db;
  queue: Queue | null;
}

const Params = z.object({ runId: z.uuid() });
const Body = z.object({ login: z.string().min(1).max(100) });
const IN_PROGRESS = new Set(['queued', 'generating', 'verifying', 'delivering']);
/** An in-progress state older than this is treated as dead (worker crash) and may be restarted. */
const STALE_MS = 30 * 60_000;

async function eligibleCount(db: Db, runId: string) {
  const [scenarios, features] = await Promise.all([listScenarios(db, runId), listFeatures(db, runId)]);
  return eligibleForSpecs(scenarios, new Map(features.map((f) => [f.id, f.outcome]))).length;
}

/** Phase 7 "Generate regression specs": status + trigger, mounted under /internal. */
export function specsRoutes(internal: FastifyInstance, d: SpecsRouteDeps) {
  internal.get('/runs/:runId/specs', async (req, reply): Promise<SpecsView | undefined> => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const run = await getRun(d.db, p.data.runId);
    if (!run) return reply.code(404).send({ error: 'run not found' });
    return {
      state: run.meta.specs ?? null,
      specs: await listGeneratedSpecs(d.db, run.id),
      eligible: await eligibleCount(d.db, run.id),
    };
  });

  internal.post('/runs/:runId/specs', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Body.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const run = await getRun(d.db, p.data.runId);
    if (!run) return reply.code(404).send({ error: 'run not found' });
    if (run.status !== 'awaiting_review' && run.status !== 'completed')
      return reply.code(409).send({ error: 'specs can be generated once the run has finished testing' });
    const platform = (run.config as { target?: { platform?: string } }).target?.platform ?? 'web';
    if (platform !== 'web')
      return reply.code(422).send({
        error: 'Spec generation writes Playwright tests, so it is available for web runs only (for now).',
      });
    const cur = run.meta.specs;
    if (cur && IN_PROGRESS.has(cur.status) && Date.now() - Date.parse(cur.startedAt) < STALE_MS)
      return reply.code(409).send({ error: 'spec generation is already in progress' });
    if ((await eligibleCount(d.db, run.id)) === 0)
      return reply
        .code(422)
        .send({ error: 'No approved scenarios yet: accept a feature or mark scenarios as passed first' });
    if (!d.queue) return reply.code(503).send({ error: 'queue unavailable' });
    const state = {
      status: 'queued' as const,
      requestedBy: b.data.login,
      startedAt: new Date().toISOString(),
    };
    await updateRun(d.db, run.id, { meta: { ...run.meta, specs: state } });
    await d.queue.send(
      JOB_NAMES.generateSpecs,
      { runId: run.id },
      { singletonKey: `specs:${run.id}:${Date.now()}`, retryLimit: 0 },
    );
    await appendEvent(d.db, run.id, 'specs.requested', {}, b.data.login);
    return reply.code(202).send({ state });
  });
}
