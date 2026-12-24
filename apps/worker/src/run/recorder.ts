import { randomUUID } from 'node:crypto';
import type {
  ActionDecision,
  AiVerdict,
  FeatureStatus,
  FeatureView,
  FeedbackKind,
  FeedbackView,
  Plan,
  Risk,
  ScenarioStatus,
  ScenarioView,
  Severity,
} from '@air/shared';

export interface NewAction {
  scenarioId: string;
  seq: number;
  tool: string;
  args: unknown;
  reason: string;
  risk: Risk;
  targetLabel: string | null;
  requiresApproval: boolean;
  duringTakeover?: boolean;
}

export interface ActionResultPatch {
  locator?: string | null;
  decision?: ActionDecision;
  decidedBy?: string | null;
  rejectReason?: string | null;
  ok?: boolean;
  error?: string | null;
  result?: unknown;
  shotBeforeKey?: string | null;
  shotAfterKey?: string | null;
  startedAt?: Date;
  finishedAt?: Date;
}

export interface NewFeedback {
  featureId: string | null;
  scenarioId: string | null;
  actionId: string | null;
  attempt: number | null;
  kind: FeedbackKind;
  severity: Severity;
  body: string;
  screenshotKey: string | null;
  source: 'human' | 'ai_suggestion';
  state: 'draft' | 'accepted';
  author: string;
}

/**
 * Persistence seam for the worker. The CLI uses MemoryRecorder; dashboard/production runs use the
 * DB + S3 recorder (Phase 5), which writes as the run goes (§5.18).
 */
export interface Recorder {
  loadFeatures(plan: Plan): Promise<FeatureView[]>;
  updateFeature(
    id: string,
    patch: {
      status?: FeatureStatus;
      attempts?: number;
      skipReason?: string | null;
      outcome?: FeatureView['outcome'];
      briefingAckBy?: string;
      started?: boolean;
      finished?: boolean;
    },
  ): Promise<FeatureView>;
  /** Scenario row for (feature, plan scenario, attempt); attempt 1 rows may already exist from the plan. */
  ensureScenario(v: {
    featureId: string | null;
    planScenarioId: string;
    ord: number;
    title: string;
    attempt: number;
  }): Promise<ScenarioView>;
  updateScenario(
    id: string,
    patch: { status?: ScenarioStatus; aiVerdict?: AiVerdict | null; started?: boolean; finished?: boolean },
  ): Promise<ScenarioView>;
  insertAction(a: NewAction): Promise<string>;
  updateAction(id: string, patch: ActionResultPatch): Promise<void>;
  /** Stores a JPEG and returns its key (or null when storage is unavailable). */
  saveImage(key: string, jpeg: Buffer): Promise<string | null>;
  saveArtifacts(
    scenarioId: string,
    files: { tracePath: string | null; videoPath: string | null },
  ): Promise<void>;
  addUsage(tokensIn: number, tokensOut: number, cost: number): Promise<number>;
  appendEvent(type: string, payload: unknown, actor?: string | null): Promise<void>;
  createFeedback(f: NewFeedback): Promise<FeedbackView>;
  /** Dismisses AI suggestions still in draft on these scenario rows; returns the updated ones. */
  dismissSuggestions(scenarioIds: string[]): Promise<FeedbackView[]>;
  heartbeat(): Promise<void>;
  imageUrl(key: string): Promise<string | null>;
}

export class MemoryRecorder implements Recorder {
  features = new Map<string, FeatureView>();
  scenarios = new Map<string, ScenarioView>();
  actions = new Map<string, NewAction & ActionResultPatch & { id: string }>();
  images = new Map<string, Buffer>();
  events: { type: string; payload: unknown; actor: string | null }[] = [];
  feedback: FeedbackView[] = [];
  cost = 0;
  runId: string;

  constructor(runId: string = randomUUID()) {
    this.runId = runId;
  }

  async loadFeatures(plan: Plan) {
    if (!this.features.size)
      plan.features.forEach((f, i) => {
        const id = randomUUID();
        this.features.set(id, {
          id,
          planFeatureId: f.id,
          ord: i,
          title: f.title,
          status: 'pending',
          attempts: 0,
          outcome: null,
          checklist: f.reviewerChecklist.map((item) => ({ item, state: 'unset' as const })),
          clickupTaskIds: f.clickupTaskIds,
          skipReason: null,
        });
      });
    return [...this.features.values()].sort((a, b) => a.ord - b.ord);
  }
  async updateFeature(id: string, patch: Parameters<Recorder['updateFeature']>[1]) {
    const f = this.features.get(id);
    if (!f) throw new Error(`feature ${id}`);
    const next: FeatureView = {
      ...f,
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
      ...(patch.skipReason !== undefined ? { skipReason: patch.skipReason } : {}),
      ...(patch.outcome !== undefined ? { outcome: patch.outcome } : {}),
    };
    this.features.set(id, next);
    return next;
  }
  async ensureScenario(v: Parameters<Recorder['ensureScenario']>[0]) {
    const existing = [...this.scenarios.values()].find(
      (s) => s.planScenarioId === v.planScenarioId && s.attempt === v.attempt && s.featureId === v.featureId,
    );
    if (existing) return existing;
    const s: ScenarioView = {
      id: randomUUID(),
      featureId: v.featureId,
      planScenarioId: v.planScenarioId,
      attempt: v.attempt,
      ord: v.ord,
      title: v.title,
      status: 'pending',
      aiVerdict: null,
      humanVerdict: null,
      humanNote: null,
    };
    this.scenarios.set(s.id, s);
    return s;
  }
  async updateScenario(id: string, patch: Parameters<Recorder['updateScenario']>[1]) {
    const s = this.scenarios.get(id)!;
    const next = {
      ...s,
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.aiVerdict !== undefined ? { aiVerdict: patch.aiVerdict } : {}),
    };
    this.scenarios.set(id, next);
    return next;
  }
  async insertAction(a: NewAction) {
    const id = randomUUID();
    this.actions.set(id, { ...a, id });
    return id;
  }
  async updateAction(id: string, patch: ActionResultPatch) {
    const a = this.actions.get(id);
    if (a) this.actions.set(id, { ...a, ...patch });
  }
  async saveImage(key: string, jpeg: Buffer) {
    this.images.set(key, jpeg);
    return key;
  }
  async saveArtifacts() {}
  async addUsage(_i: number, _o: number, cost: number) {
    this.cost += cost;
    return this.cost;
  }
  async appendEvent(type: string, payload: unknown, actor?: string | null) {
    this.events.push({ type, payload, actor: actor ?? null });
  }
  async createFeedback(f: NewFeedback) {
    const now = new Date().toISOString();
    const v: FeedbackView = {
      id: randomUUID(),
      runId: this.runId,
      checklistItem: null,
      videoTsMs: null,
      createdAt: now,
      updatedAt: now,
      ...f,
    };
    this.feedback.push(v);
    return v;
  }
  async dismissSuggestions(scenarioIds: string[]) {
    const out: FeedbackView[] = [];
    for (const [i, f] of this.feedback.entries()) {
      if (
        f.source !== 'ai_suggestion' ||
        f.state !== 'draft' ||
        !f.scenarioId ||
        !scenarioIds.includes(f.scenarioId)
      )
        continue;
      const v = { ...f, state: 'dismissed' as const, updatedAt: new Date().toISOString() };
      this.feedback[i] = v;
      out.push(v);
    }
    return out;
  }
  async heartbeat() {}
  async imageUrl() {
    return null;
  }
}
