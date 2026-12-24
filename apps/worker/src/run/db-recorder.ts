import { readFile } from 'node:fs/promises';
import {
  addRunUsage,
  appendEvent,
  insertAction,
  insertFeedback,
  insertScenario,
  listFeatures,
  listFeedback,
  listScenarios,
  materializePlan,
  toFeatureView,
  toFeedbackView,
  toScenarioView,
  updateAction,
  updateFeature,
  updateFeedback,
  updateRun,
  updateScenario,
  type Db,
} from '@air/db';
import type { Plan } from '@air/shared';
import type { Storage, UploadQueue } from '@air/db';
import type { ActionResultPatch, NewAction, NewFeedback, Recorder } from './recorder.ts';

/**
 * Production recorder (§5.18): rows are written as the run goes; images and artifacts upload in the
 * background through a bounded queue so the agent never waits on S3.
 */
export class DbRecorder implements Recorder {
  private readonly db: Db;
  private readonly runId: string;
  private readonly storage: Storage | null;
  private readonly uploads: UploadQueue | null;
  constructor(db: Db, runId: string, storage: Storage | null, uploads: UploadQueue | null) {
    this.db = db;
    this.runId = runId;
    this.storage = storage;
    this.uploads = uploads;
  }

  async loadFeatures(plan: Plan) {
    let rows = await listFeatures(this.db, this.runId);
    if (!rows.length) {
      await materializePlan(this.db, this.runId, plan);
      rows = await listFeatures(this.db, this.runId);
    }
    return rows.map(toFeatureView);
  }

  async updateFeature(id: string, patch: Parameters<Recorder['updateFeature']>[1]) {
    const now = new Date();
    const row = await updateFeature(this.db, id, {
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
      ...(patch.skipReason !== undefined ? { skipReason: patch.skipReason } : {}),
      ...(patch.outcome !== undefined ? { outcome: patch.outcome } : {}),
      ...(patch.briefingAckBy ? { briefingAckBy: patch.briefingAckBy, briefingAckAt: now } : {}),
      ...(patch.started ? { startedAt: now } : {}),
      ...(patch.finished ? { finishedAt: now } : {}),
    });
    return toFeatureView(row);
  }

  async ensureScenario(v: Parameters<Recorder['ensureScenario']>[0]) {
    const existing = (await listScenarios(this.db, this.runId)).find(
      (s) => s.planScenarioId === v.planScenarioId && s.attempt === v.attempt && s.featureId === v.featureId,
    );
    if (existing) return toScenarioView(existing);
    return toScenarioView(
      await insertScenario(this.db, {
        runId: this.runId,
        featureId: v.featureId,
        planScenarioId: v.planScenarioId,
        ord: v.ord,
        title: v.title,
        attempt: v.attempt,
      }),
    );
  }

  async updateScenario(id: string, patch: Parameters<Recorder['updateScenario']>[1]) {
    const now = new Date();
    return toScenarioView(
      await updateScenario(this.db, id, {
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.aiVerdict !== undefined ? { aiVerdict: patch.aiVerdict } : {}),
        ...(patch.started ? { startedAt: now } : {}),
        ...(patch.finished ? { finishedAt: now } : {}),
      }),
    );
  }

  async insertAction(a: NewAction) {
    const row = await insertAction(this.db, {
      scenarioId: a.scenarioId,
      seq: a.seq,
      tool: a.tool,
      args: a.args ?? {},
      reason: a.reason,
      risk: a.risk,
      targetLabel: a.targetLabel,
      requiresApproval: a.requiresApproval,
      duringTakeover: a.duringTakeover ?? false,
      startedAt: new Date(),
    });
    return row.id;
  }

  async updateAction(id: string, patch: ActionResultPatch) {
    await updateAction(this.db, id, patch);
  }

  async saveImage(key: string, jpeg: Buffer) {
    if (!this.storage || !this.uploads) return null;
    const full = `runs/${this.runId}/${key}`;
    const storage = this.storage;
    this.uploads.push(() => storage.put(full, jpeg, 'image/jpeg'));
    return full;
  }

  async saveArtifacts(scenarioId: string, files: { tracePath: string | null; videoPath: string | null }) {
    if (!this.storage || !this.uploads) return;
    const storage = this.storage;
    const patch: { traceKey?: string; videoKey?: string } = {};
    if (files.tracePath) {
      const key = `runs/${this.runId}/scenarios/${scenarioId}/trace.zip`;
      // read now: the session deletes its artifact dir when it closes
      const buf = await readFile(files.tracePath);
      this.uploads.push(() => storage.put(key, buf, 'application/zip'));
      patch.traceKey = key;
    }
    if (files.videoPath) {
      // Browser runs record WebM (Playwright); app runs record MP4 (Appium).
      const mp4 = files.videoPath.endsWith('.mp4');
      const key = `runs/${this.runId}/scenarios/${scenarioId}/video.${mp4 ? 'mp4' : 'webm'}`;
      const buf = await readFile(files.videoPath).catch(() => null);
      if (buf) this.uploads.push(() => storage.put(key, buf, mp4 ? 'video/mp4' : 'video/webm'));
      patch.videoKey = key;
    }
    if (patch.traceKey || patch.videoKey) await updateScenario(this.db, scenarioId, patch);
  }

  async addUsage(tokensIn: number, tokensOut: number, cost: number) {
    return addRunUsage(this.db, this.runId, tokensIn, tokensOut, cost);
  }

  async appendEvent(type: string, payload: unknown, actor?: string | null) {
    await appendEvent(this.db, this.runId, type, payload, actor);
  }

  async createFeedback(f: NewFeedback) {
    return toFeedbackView(await insertFeedback(this.db, { runId: this.runId, ...f }));
  }

  async dismissSuggestions(scenarioIds: string[]) {
    if (!scenarioIds.length) return [];
    const stale = (await listFeedback(this.db, this.runId)).filter(
      (f) =>
        f.source === 'ai_suggestion' &&
        f.state === 'draft' &&
        f.scenarioId &&
        scenarioIds.includes(f.scenarioId),
    );
    const out = [];
    for (const f of stale) {
      const row = await updateFeedback(this.db, f.id, { state: 'dismissed' });
      if (row) out.push(toFeedbackView(row));
    }
    return out;
  }

  async heartbeat() {
    await updateRun(this.db, this.runId, { heartbeatAt: new Date() });
  }

  async imageUrl(key: string) {
    return this.storage ? this.storage.url(key) : null;
  }

  /** Waits for background uploads (call before the job ends: artifacts may be deleted after). */
  async flush() {
    await this.uploads?.drain();
  }
}
