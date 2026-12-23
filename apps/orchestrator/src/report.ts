import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  appendEvent,
  getRepo,
  getRun,
  latestPlan,
  listActions,
  listEvents,
  listFeatures,
  listFeedback,
  listScenarios,
  toFeatureView,
  toFeedbackView,
  toScenarioView,
  updateScenario,
  type Db,
  type Storage,
} from '@air/db';
import { publishRunSummary, type GitAccessResolver, type GithubApp } from '@air/github';
import { latestAttempts, VerdictBody, type Plan, type ReportLog, type RunReport } from '@air/shared';
import { toRunSummary } from './summary.ts';

export interface ReportDeps {
  db: Db;
  storage: Storage | null;
  gh: GithubApp | null;
  gitAccess?: GitAccessResolver;
  dashboardUrl: string;
  log: { warn(o: object, m?: string): void };
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Builds the report (§5.19); artifact keys become 1-hour presigned URLs, never raw bucket paths. */
export async function buildReport(d: ReportDeps, runId: string): Promise<RunReport | null> {
  const run = await getRun(d.db, runId);
  const repo = run && (await getRepo(d.db, run.repoId));
  if (!run || !repo) return null;
  const [features, scenarios, feedback, planRow, events] = await Promise.all([
    listFeatures(d.db, runId),
    listScenarios(d.db, runId),
    listFeedback(d.db, runId),
    latestPlan(d.db, runId),
    listEvents(d.db, runId, ['log.console', 'log.network']),
  ]);
  const actions = await listActions(
    d.db,
    scenarios.map((s) => s.id),
  );
  const prefix = `runs/${runId}/`;
  const url = async (key: string | null) =>
    key && d.storage && key.startsWith(prefix) ? d.storage.url(key).catch(() => null) : null;

  const logsBy = new Map<string, ReportLog[]>();
  for (const e of events) {
    const p = e.payload as {
      scenarioId?: string | null;
      level?: string;
      text?: string;
      url?: string;
      method?: string;
      status?: number | null;
      failure?: string;
    };
    if (!p.scenarioId) continue;
    const entry: ReportLog =
      e.type === 'log.console'
        ? {
            ts: e.ts.toISOString(),
            kind: 'console',
            text: p.text ?? '',
            ...(p.level ? { level: p.level } : {}),
            ...(p.url ? { url: p.url } : {}),
          }
        : {
            ts: e.ts.toISOString(),
            kind: 'network',
            text: `${p.method ?? ''} ${p.failure ?? p.status ?? ''}`.trim(),
            ...(p.url ? { url: p.url } : {}),
            status: p.status ?? null,
          };
    const list = logsBy.get(p.scenarioId) ?? [];
    list.push(entry);
    logsBy.set(p.scenarioId, list);
  }

  return {
    run: toRunSummary(run, repo),
    error: run.error,
    prTitle: run.meta.prTitle ?? null,
    plan: (planRow?.plan as Plan | undefined) ?? null,
    features: features.map(toFeatureView),
    feedback: await Promise.all(
      feedback
        .map(toFeedbackView)
        .map(async (f) => ({ ...f, screenshotKey: (await url(f.screenshotKey)) ?? null })),
    ),
    tokensIn: run.tokensIn,
    tokensOut: run.tokensOut,
    scenarios: await Promise.all(
      scenarios.map(async (s) => ({
        ...toScenarioView(s),
        startedAt: iso(s.startedAt),
        finishedAt: iso(s.finishedAt),
        traceUrl: await url(s.traceKey),
        videoUrl: await url(s.videoKey),
        logs: logsBy.get(s.id) ?? [],
        actions: await Promise.all(
          actions
            .filter((a) => a.scenarioId === s.id)
            .map(async (a) => ({
              id: a.id,
              scenarioId: a.scenarioId,
              seq: a.seq,
              tool: a.tool,
              args: a.args,
              reason: a.reason,
              risk: a.risk,
              targetLabel: a.targetLabel,
              requiresApproval: a.requiresApproval,
              locator: a.locator,
              decision: a.decision,
              decidedBy: a.decidedBy,
              rejectReason: a.rejectReason,
              duringTakeover: a.duringTakeover,
              ok: a.ok,
              error: a.error,
              shotBefore: await url(a.shotBeforeKey),
              shotAfter: await url(a.shotAfterKey),
              startedAt: iso(a.startedAt),
              finishedAt: iso(a.finishedAt),
            })),
        ),
      })),
    ),
  };
}

/** Report + human verdict endpoints, mounted under /internal. */
export function reportRoutes(internal: FastifyInstance, d: ReportDeps) {
  const Params = z.object({ runId: z.uuid() });
  const SParams = Params.extend({ scenarioId: z.uuid() });
  const Login = z.object({ login: z.string().min(1).max(100) });

  internal.get('/runs/:runId/report', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const r = await buildReport(d, p.data.runId);
    return r ?? reply.code(404).send({ error: 'run not found' });
  });

  internal.post('/runs/:runId/scenarios/:scenarioId/verdict', async (req, reply) => {
    const p = SParams.safeParse(req.params);
    const b = VerdictBody.extend(Login.shape).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const scenario = (await listScenarios(d.db, p.data.runId)).find((s) => s.id === p.data.scenarioId);
    if (!scenario) return reply.code(404).send({ error: 'scenario not found' });
    const row = await updateScenario(d.db, scenario.id, {
      humanVerdict: b.data.verdict,
      humanNote: b.data.note ?? null,
    });
    await appendEvent(
      d.db,
      p.data.runId,
      'scenario.verdict',
      { scenarioId: scenario.id, verdict: b.data.verdict, note: b.data.note ?? null },
      b.data.login,
    );
    void publishRunSummary(d.db, d.gh, p.data.runId, {
      dashboardUrl: d.dashboardUrl,
      log: d.log,
      ...(d.gitAccess ? { gitAccess: d.gitAccess } : {}),
    });
    return toScenarioView(row);
  });

  /** "Mark all AI-passed as pass" (only scenarios without a human verdict, latest attempt). */
  internal.post('/runs/:runId/verdicts/accept-ai-passed', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Login.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const targets = latestAttempts(await listScenarios(d.db, p.data.runId)).filter(
      (s) => !s.humanVerdict && s.aiVerdict?.verdict === 'pass',
    );
    for (const s of targets) await updateScenario(d.db, s.id, { humanVerdict: 'pass' });
    await appendEvent(d.db, p.data.runId, 'scenario.verdict.bulk', { count: targets.length }, b.data.login);
    void publishRunSummary(d.db, d.gh, p.data.runId, {
      dashboardUrl: d.dashboardUrl,
      log: d.log,
      ...(d.gitAccess ? { gitAccess: d.gitAccess } : {}),
    });
    return { updated: targets.length };
  });
}
