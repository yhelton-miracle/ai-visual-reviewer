/* eslint-disable svelte/prefer-svelte-reactivity -- Maps/Sets here are short-lived locals, never reactive state */
import { estimateFeatureMinutes, Plan, type PlanFeature, type PlanScenario, type Risk } from '@air/shared';

export type Issue = { path: string; message: string };

export function slugify(s: string, taken: Set<string>): string {
  const base =
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'item';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

const clone = <T>(v: T): T => structuredClone($state.snapshot(v) as T);

/**
 * Editable plan with undo/redo and live validation (§5.17). Scenarios stay grouped by feature in the
 * order features appear, which is the order the guided review walks through them.
 */
export class PlanEditor {
  plan: Plan = $state() as Plan;
  private past: string[] = [];
  private future: string[] = [];
  private saved = $state('');
  canUndo = $state(false);
  canRedo = $state(false);

  constructor(initial: Plan) {
    this.plan = structuredClone(initial);
    this.saved = JSON.stringify(initial);
  }

  readonly issues: Issue[] = $derived.by(() => {
    const r = Plan.safeParse(cleanPlan(this.plan));
    return r.success ? [] : r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  });
  readonly valid = $derived(this.issues.length === 0);
  readonly dirty = $derived(JSON.stringify(this.plan) !== this.saved);
  readonly minutes = $derived(
    Object.fromEntries(this.plan.features.map((f) => [f.id, estimateFeatureMinutes(this.scenariosOf(f.id))])),
  );
  readonly totalMinutes = $derived(Object.values(this.minutes).reduce((a, b) => a + b, 0));

  scenariosOf(featureId: string): PlanScenario[] {
    return this.plan.scenarios.filter((s) => s.featureId === featureId);
  }
  issuesFor(prefix: string): Issue[] {
    return this.issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`));
  }
  featureIndex(id: string) {
    return this.plan.features.findIndex((f) => f.id === id);
  }
  scenarioIndex(id: string) {
    return this.plan.scenarios.findIndex((s) => s.id === id);
  }

  /** Every mutation goes through here so it can be undone. */
  edit(fn: (p: Plan) => void) {
    this.past.push(JSON.stringify(this.plan));
    if (this.past.length > 200) this.past.shift();
    this.future = [];
    const next = clone(this.plan);
    fn(next);
    this.plan = this.normalize(next);
    this.sync();
  }
  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(JSON.stringify(this.plan));
    this.plan = JSON.parse(prev) as Plan;
    this.sync();
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(JSON.stringify(this.plan));
    this.plan = JSON.parse(next) as Plan;
    this.sync();
  }
  markSaved() {
    this.saved = JSON.stringify(this.plan);
  }
  private sync() {
    this.canUndo = this.past.length > 0;
    this.canRedo = this.future.length > 0;
  }
  /** Keeps scenarios ordered by their feature's position (stable within a feature). */
  private normalize(p: Plan): Plan {
    const order = new Map(p.features.map((f, i) => [f.id, i]));
    p.scenarios = p.scenarios
      .map((s, i) => ({ s, i }))
      .sort((a, b) => (order.get(a.s.featureId) ?? 99) - (order.get(b.s.featureId) ?? 99) || a.i - b.i)
      .map((x) => x.s);
    return p;
  }

  // ── operations ─────────────────────────────────────────────────────────
  updateFeature(id: string, patch: Partial<PlanFeature>) {
    this.edit((p) => {
      const f = p.features.find((x) => x.id === id);
      if (f) Object.assign(f, patch);
    });
  }
  updateScenario(id: string, patch: Partial<PlanScenario>) {
    this.edit((p) => {
      const s = p.scenarios.find((x) => x.id === id);
      if (s) Object.assign(s, patch);
    });
  }
  addFeature(title: string): string {
    const id = slugify(title, new Set(this.plan.features.map((f) => f.id)));
    const sid = slugify(`${id}-check`, new Set(this.plan.scenarios.map((s) => s.id)));
    this.edit((p) => {
      p.features.push({
        id,
        title,
        description: '',
        whatChanged: [],
        howWeTest: '',
        reviewerChecklist: [''],
        outOfScope: [],
        clickupTaskIds: [],
        relatedFiles: [],
      });
      p.scenarios.push(this.blankScenario(sid, id));
    });
    return id;
  }
  addScenario(featureId: string): string {
    const sid = slugify(`${featureId}-scenario`, new Set(this.plan.scenarios.map((s) => s.id)));
    this.edit((p) => {
      p.scenarios.push(this.blankScenario(sid, featureId));
    });
    return sid;
  }
  private blankScenario(id: string, featureId: string): PlanScenario {
    return {
      id,
      featureId,
      title: '',
      rationale: '',
      startPath: '/',
      steps: [''],
      expected: [''],
      risk: 'medium' as Risk,
      relatedFiles: [],
    };
  }
  deleteFeature(id: string) {
    this.edit((p) => {
      p.features = p.features.filter((f) => f.id !== id);
      p.scenarios = p.scenarios.filter((s) => s.featureId !== id);
    });
  }
  deleteScenario(id: string) {
    this.edit((p) => {
      p.scenarios = p.scenarios.filter((s) => s.id !== id);
    });
  }
  /** Moves `from` before/after `to` in feature order. */
  moveFeature(fromId: string, toId: string, after = false) {
    if (fromId === toId) return;
    this.edit((p) => {
      const from = p.features.findIndex((f) => f.id === fromId);
      if (from < 0) return;
      const [f] = p.features.splice(from, 1);
      let to = p.features.findIndex((x) => x.id === toId);
      if (to < 0 || !f) return;
      if (after) to += 1;
      p.features.splice(to, 0, f);
    });
  }
  moveFeatureBy(id: string, delta: number) {
    const i = this.featureIndex(id);
    const target = this.plan.features[i + delta];
    if (target) this.moveFeature(id, target.id, delta > 0);
  }
  /** Moves a scenario before `beforeId` (or to the end of `featureId` when `beforeId` is null). */
  moveScenario(id: string, featureId: string, beforeId: string | null) {
    if (id === beforeId) return;
    this.edit((p) => {
      const from = p.scenarios.findIndex((s) => s.id === id);
      if (from < 0) return;
      const [s] = p.scenarios.splice(from, 1);
      if (!s) return;
      s.featureId = featureId;
      let to = beforeId ? p.scenarios.findIndex((x) => x.id === beforeId) : -1;
      if (to < 0) {
        const lastOfFeature = p.scenarios.map((x) => x.featureId).lastIndexOf(featureId);
        to = lastOfFeature < 0 ? p.scenarios.length : lastOfFeature + 1;
      }
      p.scenarios.splice(to, 0, s);
    });
  }
  /** Merges feature `fromId` into `intoId`: scenarios, lists and task ids move over. */
  mergeFeature(fromId: string, intoId: string) {
    if (fromId === intoId) return;
    this.edit((p) => {
      const from = p.features.find((f) => f.id === fromId);
      const into = p.features.find((f) => f.id === intoId);
      if (!from || !into) return;
      const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];
      into.whatChanged = uniq([...into.whatChanged, ...from.whatChanged]);
      into.reviewerChecklist = uniq([...into.reviewerChecklist, ...from.reviewerChecklist]).slice(0, 8);
      into.outOfScope = uniq([...into.outOfScope, ...from.outOfScope]);
      into.clickupTaskIds = uniq([...into.clickupTaskIds, ...from.clickupTaskIds]);
      into.relatedFiles = uniq([...into.relatedFiles, ...from.relatedFiles]);
      for (const s of p.scenarios) if (s.featureId === fromId) s.featureId = intoId;
      p.features = p.features.filter((f) => f.id !== fromId);
    });
  }
}

/** The plan as sent to the server: optional lists lose their blank rows, text is trimmed. */
export function cleanPlan(plan: Plan): Plan {
  const t = (a: string[]) => a.map((x) => x.trim()).filter(Boolean);
  return {
    ...plan,
    features: plan.features.map((f) => ({
      ...f,
      title: f.title.trim(),
      whatChanged: t(f.whatChanged),
      outOfScope: t(f.outOfScope),
      clickupTaskIds: t(f.clickupTaskIds),
      reviewerChecklist: t(f.reviewerChecklist),
    })),
    scenarios: plan.scenarios.map((s) => ({
      ...s,
      title: s.title.trim(),
      steps: t(s.steps),
      expected: t(s.expected),
      startPath: s.startPath.trim(),
    })),
  };
}

/** Changed files no feature claims (`relatedFiles`) — likely untested parts of the PR. */
export function uncoveredFiles(plan: Plan, changed: { path: string; kind?: string | undefined }[]): string[] {
  const covered = new Set([
    ...plan.features.flatMap((f) => f.relatedFiles),
    ...plan.scenarios.flatMap((s) => s.relatedFiles),
  ]);
  return changed
    .filter((c) => (c.kind === 'ui' || c.kind === 'api') && !covered.has(c.path))
    .map((c) => c.path);
}
