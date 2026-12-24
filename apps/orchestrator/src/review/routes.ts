import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  appendEvent,
  createSubmission,
  deleteFeedback,
  getFeedback,
  insertFeedback,
  latestSubmission,
  listDeliveries,
  listFeatures,
  listFeedback,
  setRunStatus,
  toDeliveryView,
  toFeatureView,
  toFeedbackView,
  updateDelivery,
  updateFeature,
  updateFeedback,
  updateRun,
  type DeliveryRow,
  type Queue,
  type Storage,
} from '@air/db';
import {
  defaultSeverity,
  FeaturePatch,
  FeedbackCreate,
  FeedbackPatch,
  JOB_NAMES,
  SubmitBody,
  toClickupMarkdown,
  toGithubMarkdown,
  toSlackBlocks,
  type FeedbackView,
  type ReviewPreview,
  type ReviewState,
  type ServerMessageBody,
} from '@air/shared';
import { clickupRef, deliverAll, type DeliverDeps } from './deliver/index.ts';
import {
  buildReviewReport,
  clickupTargets,
  loadRun,
  resolveDestinations,
  submitIssues,
  SUBMITTABLE,
  type ReviewContext,
} from './model.ts';

export interface ReviewRouteDeps extends ReviewContext, DeliverDeps {
  storage: Storage | null;
  queue: Queue | null;
}

const Params = z.object({ runId: z.uuid() });
const Login = z.object({ login: z.string().min(1).max(100) });
const MAX_SHOT_BYTES = 3 * 1024 * 1024;

/** Feedback CRUD, feature edits, destinations, preview, submit, retry and resume — mounted under /internal. */
export function reviewRoutes(internal: FastifyInstance, d: ReviewRouteDeps) {
  const broadcast = (runId: string, body: ServerMessageBody) => d.broadcast(runId, body);
  const shotUrl = async (key: string | null, runId: string) =>
    key && d.storage && key.startsWith(`runs/${runId}/`) ? d.storage.url(key).catch(() => null) : null;
  /** Feedback as the dashboard sees it: `screenshotKey` becomes a 1-hour URL (as in the report). */
  const view = async (f: Parameters<typeof toFeedbackView>[0]): Promise<FeedbackView> => {
    const v = toFeedbackView(f);
    return { ...v, screenshotKey: await shotUrl(v.screenshotKey, v.runId) };
  };

  // ── feedback ─────────────────────────────────────────────────────────────
  internal.get('/runs/:runId/feedback', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return Promise.all((await listFeedback(d.db, p.data.runId)).map(view));
  });

  internal.post('/runs/:runId/feedback', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = FeedbackCreate.extend(Login.shape).safeParse(req.body);
    if (!p.success || !b.success)
      return reply.code(400).send({ error: 'invalid request', issues: b.error?.issues });
    const runId = p.data.runId;
    if (!(await loadRun(d.db, runId))) return reply.code(404).send({ error: 'run not found' });
    if (b.data.featureId) {
      const features = await listFeatures(d.db, runId);
      if (!features.some((f) => f.id === b.data.featureId))
        return reply.code(400).send({ error: 'feature is not part of this run' });
    }
    let screenshotKey: string | null = null;
    if (b.data.screenshotJpegBase64) {
      const bytes = Buffer.from(b.data.screenshotJpegBase64, 'base64');
      const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      if (!isJpeg || bytes.length > MAX_SHOT_BYTES)
        return reply.code(400).send({ error: 'screenshot must be a JPEG under 3 MB' });
      if (d.storage) {
        screenshotKey = `runs/${runId}/feedback/${randomUUID()}.jpg`;
        await d.storage.put(screenshotKey, bytes, 'image/jpeg');
      }
    }
    const row = await insertFeedback(d.db, {
      runId,
      featureId: b.data.featureId ?? null,
      scenarioId: b.data.scenarioId ?? null,
      actionId: b.data.actionId ?? null,
      attempt: b.data.attempt ?? null,
      kind: b.data.kind,
      severity: b.data.severity ?? defaultSeverity(b.data.kind),
      body: b.data.body,
      checklistItem: b.data.checklistItem ?? null,
      screenshotKey,
      videoTsMs: b.data.videoTsMs ?? null,
      source: 'human',
      state: 'accepted',
      author: b.data.login,
    });
    const v = await view(row);
    broadcast(runId, { type: 'feedback.updated', feedback: v });
    return reply.code(201).send(v);
  });

  const FParams = Params.extend({ feedbackId: z.uuid() });
  internal.patch('/runs/:runId/feedback/:feedbackId', async (req, reply) => {
    const p = FParams.safeParse(req.params);
    const b = FeedbackPatch.extend(Login.shape).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const cur = await getFeedback(d.db, p.data.feedbackId);
    if (!cur || cur.runId !== p.data.runId) return reply.code(404).send({ error: 'feedback not found' });
    const { removeScreenshot, login, ...patch } = b.data;
    const row = await updateFeedback(d.db, cur.id, {
      ...patch,
      ...(removeScreenshot ? { screenshotKey: null } : {}),
    });
    if (patch.state && patch.state !== cur.state) {
      await appendEvent(d.db, p.data.runId, `feedback.${patch.state}`, { feedbackId: cur.id }, login);
    }
    const v = await view(row!);
    broadcast(p.data.runId, { type: 'feedback.updated', feedback: v });
    return v;
  });

  internal.delete('/runs/:runId/feedback/:feedbackId', async (req, reply) => {
    const p = FParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid request' });
    const cur = await getFeedback(d.db, p.data.feedbackId);
    if (!cur || cur.runId !== p.data.runId) return reply.code(404).send({ error: 'feedback not found' });
    await deleteFeedback(d.db, cur.id);
    broadcast(p.data.runId, { type: 'feedback.updated', feedbackId: cur.id, deleted: true });
    return reply.code(204).send();
  });

  /** Short-lived URL for a screenshot; the dashboard redirects to it behind its own auth. */
  internal.get('/runs/:runId/feedback/:feedbackId/screenshot', async (req, reply) => {
    const p = FParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid request' });
    const cur = await getFeedback(d.db, p.data.feedbackId);
    const url = cur && cur.runId === p.data.runId ? await shotUrl(cur.screenshotKey, cur.runId) : null;
    return url ? { url } : reply.code(404).send({ error: 'no screenshot' });
  });

  /** Dismiss every remaining AI suggestion in one go. */
  internal.post('/runs/:runId/feedback/dismiss-drafts', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Login.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const drafts = (await listFeedback(d.db, p.data.runId)).filter((f) => f.state === 'draft');
    for (const f of drafts) {
      const row = await updateFeedback(d.db, f.id, { state: 'dismissed' });
      broadcast(p.data.runId, { type: 'feedback.updated', feedback: await view(row!) });
    }
    await appendEvent(d.db, p.data.runId, 'feedback.dismissed.bulk', { count: drafts.length }, b.data.login);
    return { updated: drafts.length };
  });

  // ── features ─────────────────────────────────────────────────────────────
  internal.patch('/runs/:runId/features/:featureId', async (req, reply) => {
    const p = Params.extend({ featureId: z.uuid() }).safeParse(req.params);
    const b = FeaturePatch.extend(Login.shape).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const f = (await listFeatures(d.db, p.data.runId)).find((x) => x.id === p.data.featureId);
    if (!f) return reply.code(404).send({ error: 'feature not found' });
    const { login, ...patch } = b.data;
    const row = await updateFeature(d.db, f.id, {
      ...(patch.outcome !== undefined ? { outcome: patch.outcome } : {}),
      ...(patch.checklist ? { checklist: patch.checklist } : {}),
      ...(patch.clickupTaskIds
        ? { clickupTaskIds: [...new Set(patch.clickupTaskIds.map((t) => t.trim()).filter(Boolean))] }
        : {}),
    });
    if (patch.outcome !== undefined)
      await appendEvent(
        d.db,
        p.data.runId,
        'feature.outcome',
        { featureId: f.id, outcome: patch.outcome },
        login,
      );
    const v = toFeatureView(row);
    broadcast(p.data.runId, { type: 'feature.updated', feature: v });
    return v;
  });

  // ── review ───────────────────────────────────────────────────────────────
  const state = async (runId: string): Promise<ReviewState> => {
    const sub = await latestSubmission(d.db, runId);
    return {
      submission: sub
        ? {
            id: sub.id,
            version: sub.version,
            submittedBy: sub.submittedBy,
            submittedAt: sub.submittedAt.toISOString(),
            overallComment: sub.overallComment,
          }
        : null,
      deliveries: sub ? (await listDeliveries(d.db, sub.id)).map(toDeliveryView) : [],
      feedback: await Promise.all((await listFeedback(d.db, runId)).map(view)),
    };
  };

  internal.get('/runs/:runId/review', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    if (!(await loadRun(d.db, p.data.runId))) return reply.code(404).send({ error: 'run not found' });
    return state(p.data.runId);
  });

  internal.get('/runs/:runId/review/destinations', async (req, reply) => {
    const p = Params.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return (await resolveDestinations(d, p.data.runId)) ?? reply.code(404).send({ error: 'run not found' });
  });

  const PreviewBody = Login.extend({ overallComment: z.string().max(10_000).nullable().optional() });
  internal.post('/runs/:runId/review/preview', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = PreviewBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const runId = p.data.runId;
    const prev = await latestSubmission(d.db, runId);
    const report = await buildReviewReport(d, runId, {
      reviewer: b.data.login,
      overallComment: b.data.overallComment ?? null,
      version: (prev?.version ?? 0) + 1,
    });
    const loaded = await loadRun(d.db, runId);
    if (!report || !loaded) return reply.code(404).send({ error: 'run not found' });
    const sl = loaded.cfg.report.slack;
    const targets = clickupTargets(await listFeatures(d.db, runId), loaded.run.meta.clickupTaskIds ?? []);
    const res: ReviewPreview = {
      github: toGithubMarkdown(report),
      slack: toSlackBlocks(report, {
        threadPerFeature: sl.threadPerFeature,
        mentionOnChangesRequested: sl.mentionOnChangesRequested,
      }),
      clickup: targets.map((t) => ({ taskId: t.taskId, body: toClickupMarkdown(report, t.featureIds) })),
      issues: await submitIssues(d.db, runId, loaded.run.status),
    };
    return res;
  });

  internal.post('/runs/:runId/submit', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = SubmitBody.extend(Login.shape).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const runId = p.data.runId;
    const loaded = await loadRun(d.db, runId);
    if (!loaded) return reply.code(404).send({ error: 'run not found' });
    const { run, cfg } = loaded;
    if (!SUBMITTABLE.has(run.status)) {
      return reply.code(409).send({ error: `a run that is ${run.status} cannot be submitted` });
    }
    const issues = await submitIssues(d.db, runId);
    if (issues.length) return reply.code(422).send({ error: 'review is not ready', issues });

    const prev = await latestSubmission(d.db, runId);
    const prevDeliveries = prev ? await listDeliveries(d.db, prev.id) : [];
    const carry = (target: DeliveryRow['target'], match: (r: DeliveryRow) => boolean) => {
      const r = prevDeliveries.find((x) => x.target === target && x.status === 'sent' && match(x));
      return r ? { externalId: r.externalId, externalData: r.externalData, externalUrl: r.externalUrl } : {};
    };
    const dests = b.data.destinations;
    const targets: Parameters<typeof createSubmission>[2] = [];
    if (dests.github && cfg.report.github.enabled) {
      targets.push({
        target: 'github',
        targetRef: run.prNumber ? `pr#${run.prNumber}` : `commit:${run.headSha}`,
        ...carry('github', () => true),
      });
    }
    if (dests.clickup && cfg.report.clickup.enabled) {
      const tasks = clickupTargets(await listFeatures(d.db, runId), run.meta.clickupTaskIds ?? []);
      if (!tasks.length)
        targets.push({
          target: 'clickup',
          targetRef: '—',
          status: 'skipped',
          lastError: 'No ClickUp task is linked to this run.',
        });
      for (const t of tasks) {
        targets.push({
          target: 'clickup',
          targetRef: clickupRef(t.taskId, t.featureIds),
          ...carry('clickup', (r) => r.targetRef.split('|')[0] === t.taskId),
        });
      }
    }
    if (dests.slack && cfg.report.slack.enabled && cfg.report.slack.channel) {
      targets.push({ target: 'slack', targetRef: cfg.report.slack.channel, ...carry('slack', () => true) });
    }

    const version = (prev?.version ?? 0) + 1;
    const report = await buildReviewReport(d, runId, {
      reviewer: b.data.login,
      overallComment: b.data.overallComment ?? null,
      version,
    });
    const { submission, deliveries } = await createSubmission(
      d.db,
      { runId, submittedBy: b.data.login, overallComment: report!.overallComment, payload: report },
      targets,
    );
    if (run.status !== 'completed') await setRunStatus(d.db, runId, 'completed');
    if (run.meta.fromFeatureId)
      await updateRun(d.db, runId, { meta: { ...run.meta, fromFeatureId: undefined } });
    await appendEvent(
      d.db,
      runId,
      'review.submitted',
      { submissionId: submission.id, version, result: report!.result, targets: targets.map((t) => t.target) },
      b.data.login,
    );

    const pending = deliveries.filter((x) => x.status === 'pending');
    if (d.queue) {
      for (const x of pending) {
        await d.queue.send(
          JOB_NAMES.deliverSubmission,
          { deliveryId: x.id },
          { singletonKey: x.id, retryLimit: 5, retryDelay: 5, retryBackoff: true },
        );
      }
    } else {
      void deliverAll(d, submission.id);
    }
    broadcast(runId, { type: 'run.status', status: 'completed' });
    return reply.code(201).send(await state(runId));
  });

  internal.post('/runs/:runId/deliveries/:deliveryId/retry', async (req, reply) => {
    const p = Params.extend({ deliveryId: z.uuid() }).safeParse(req.params);
    const b = Login.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const sub = await latestSubmission(d.db, p.data.runId);
    const row = sub && (await listDeliveries(d.db, sub.id)).find((x) => x.id === p.data.deliveryId);
    if (!row) return reply.code(404).send({ error: 'delivery not found on the latest submission' });
    if (row.status !== 'failed') return reply.code(409).send({ error: `delivery is ${row.status}` });
    const upd = await updateDelivery(d.db, row.id, { status: 'pending', attempts: 0, lastError: null });
    broadcast(p.data.runId, {
      type: 'delivery.updated',
      submissionId: row.submissionId,
      delivery: toDeliveryView(upd!),
    });
    if (d.queue)
      await d.queue.send(
        JOB_NAMES.deliverSubmission,
        { deliveryId: row.id },
        { retryLimit: 5, retryDelay: 5, retryBackoff: true },
      );
    else void deliverAll(d, row.submissionId);
    await appendEvent(d.db, p.data.runId, 'delivery.retry', { deliveryId: row.id }, b.data.login);
    return toDeliveryView(upd!);
  });

  /** Final review → "Resume testing" from a feature that was left untested (§5.21 idle rule). */
  internal.post('/runs/:runId/resume', async (req, reply) => {
    const p = Params.safeParse(req.params);
    const b = Login.extend({ featureId: z.uuid() }).safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    const loaded = await loadRun(d.db, p.data.runId);
    if (!loaded) return reply.code(404).send({ error: 'run not found' });
    if (loaded.run.status !== 'awaiting_review')
      return reply.code(409).send({ error: 'only a run awaiting review can resume' });
    if (!d.queue) return reply.code(503).send({ error: 'queue unavailable' });
    const features = await listFeatures(d.db, p.data.runId);
    const f = features.find((x) => x.id === b.data.featureId);
    if (!f) return reply.code(404).send({ error: 'feature not found' });
    for (const x of features.filter((x) => x.ord >= f.ord && ['not_tested', 'pending'].includes(x.status))) {
      await updateFeature(d.db, x.id, { status: 'pending', outcome: null });
    }
    await updateRun(d.db, p.data.runId, { meta: { ...loaded.run.meta, fromFeatureId: f.planFeatureId } });
    await setRunStatus(d.db, p.data.runId, 'queued');
    await d.queue.send(
      JOB_NAMES.executeRun,
      { runId: p.data.runId },
      { singletonKey: `execute:${p.data.runId}:${Date.now()}` },
    );
    await appendEvent(d.db, p.data.runId, 'run.resumed', { featureId: f.id }, b.data.login);
    return { ok: true };
  });
}
