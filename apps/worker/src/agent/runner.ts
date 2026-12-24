import {
  estimateFeatureMinutes,
  scenariosOf,
  type FeatureResult,
  type FeatureView,
  type PlanFeature,
  type ScenarioView,
} from '@air/shared';
import { GateAborted } from '../gate/gate.ts';
import type { RunController } from '../run/controller.ts';
import { runScenario, type ExecutorOptions, type ScenarioOutcome } from './executor.ts';

export type RunEnd = 'awaiting_review' | 'aborted';

export interface RunnerOptions extends ExecutorOptions {
  /** Start at this feature (plan feature id) — "Resume testing" (§5.21). */
  fromFeatureId?: string;
}

class IdleTimeout extends Error {}

/**
 * Walks the plan feature by feature. Guided mode: briefing → OK → test → feature review → re-run/next
 * (§2.4, §5.21). Continuous mode: all scenarios back to back.
 */
export async function runPlan(ctl: RunController, opts: RunnerOptions): Promise<RunEnd> {
  const { plan, config, recorder } = ctl;
  const guided = config.review.mode === 'guided';
  const features = await recorder.loadFeatures(plan);
  for (const f of features) ctl.setFeature(f);
  const startIdx = opts.fromFeatureId
    ? Math.max(
        0,
        features.findIndex((f) => f.planFeatureId === opts.fromFeatureId),
      )
    : 0;

  const update = async (f: FeatureView, patch: Parameters<typeof recorder.updateFeature>[1]) => {
    const next = await recorder.updateFeature(f.id, patch);
    ctl.setFeature(next);
    return next;
  };

  for (let i = startIdx; i < features.length; i++) {
    let feature = features[i]!;
    if (feature.status === 'done' || feature.status === 'skipped') continue;
    const pf = plan.features.find((p) => p.id === feature.planFeatureId);
    if (!pf) continue;
    const scenarios = scenariosOf(plan, pf.id);
    ctl.currentFeatureId = feature.id;

    try {
      if (guided) {
        feature = await update(feature, { status: 'briefing' });
        ctl.briefing = {
          feature: pf,
          featureRowId: feature.id,
          index: i,
          total: features.length,
          scenarios: scenarios.map((s) => ({ id: s.id, title: s.title, risk: s.risk })),
          attempt: feature.attempts + 1,
          estimatedMinutes: estimateFeatureMinutes(scenarios),
        };
        ctl.featureResults = null;
        ctl.gate.enterBriefing();
        ctl.emit({ type: 'feature.briefing', briefing: ctl.briefing });
        const d = await waitDecision(ctl);
        ctl.briefing = null;
        if (d.kind === 'skip') {
          await skipFeature(ctl, feature, d.reason, d.actor, update);
          continue;
        }
        await recorder.updateFeature(feature.id, { briefingAckBy: d.actor });
      }

      let attempt = feature.attempts + 1;
      let instruction: string | undefined;
      /** Scenario rows of earlier attempts, by plan scenario: a later pass supersedes their AI suggestions. */
      const earlier = new Map<string, string[]>();
      while (true) {
        feature = await update(feature, { status: 'testing', attempts: attempt, started: true });
        const results: FeatureResult[] = [];
        let skippedFeature: { reason: string; actor: string } | null = null;
        for (const sc of scenarios) {
          const row = await recorder.ensureScenario({
            featureId: feature.id,
            planScenarioId: sc.id,
            ord: plan.scenarios.indexOf(sc),
            title: sc.title,
            attempt,
          });
          ctl.currentScenarioId = row.id;
          ctl.setScenario(await recorder.updateScenario(row.id, { status: 'running', started: true }));
          const out = await runScenario(ctl, opts, sc, row.id, instruction);
          const done = await recorder.updateScenario(row.id, {
            status: out.status,
            aiVerdict: out.verdict,
            finished: true,
          });
          ctl.setScenario(done);
          await recorder.saveArtifacts(row.id, { tracePath: out.tracePath, videoPath: out.videoPath });
          await heartbeat(ctl);
          if (out.aborted) return 'aborted';
          if (out.status !== 'skipped') await suggestFeedback(ctl, feature, done, out, attempt);
          if (out.status === 'passed') await supersedeSuggestions(ctl, earlier.get(sc.id) ?? []);
          earlier.set(sc.id, [...(earlier.get(sc.id) ?? []), row.id]);
          results.push({
            scenarioId: row.id,
            title: sc.title,
            aiVerdict: out.status === 'skipped' ? null : out.verdict.verdict,
            summary: out.verdict.summary,
            failedChecks: out.verdict.checks
              .filter((c) => !c.pass)
              .map((c) => ({ expected: c.expected, actual: c.actual })),
          });
          skippedFeature = ctl.gate.featureSkipRequested;
          if (skippedFeature) break;
        }
        ctl.currentScenarioId = null;
        if (skippedFeature) {
          ctl.gate.dispatch({ type: 'FEATURE_DECISION_CONSUMED' });
          await skipFeature(ctl, feature, skippedFeature.reason, skippedFeature.actor, update);
          break;
        }
        if (!guided) {
          feature = await update(feature, { status: 'done', finished: true });
          break;
        }
        feature = await update(feature, { status: 'reviewing' });
        ctl.featureResults = results;
        ctl.gate.enterFeatureReview();
        ctl.emit({ type: 'feature.finished', featureId: feature.id, attempt, results });
        const d = await waitDecision(ctl);
        if (d.kind === 'rerun') {
          attempt += 1;
          instruction = d.instruction;
          ctl.systemLog(`re-run #${attempt} of “${pf.title}” requested by ${d.actor}`);
          continue;
        }
        ctl.featureResults = null;
        feature = await update(feature, { status: 'done', finished: true });
        break;
      }
    } catch (e) {
      if (e instanceof GateAborted) return 'aborted';
      if (e instanceof IdleTimeout) {
        for (const f of features.slice(i)) {
          const cur = ctl.features.get(f.id) ?? f;
          if (cur.status !== 'done' && cur.status !== 'skipped')
            await update(cur, { status: 'not_tested', outcome: 'not_tested' });
        }
        ctl.systemLog('No reviewer connected — remaining features marked not tested.');
        ctl.briefing = null;
        ctl.featureResults = null;
        return 'awaiting_review';
      }
      throw e;
    }
  }
  ctl.currentFeatureId = null;
  return 'awaiting_review';
}

async function heartbeat(ctl: RunController) {
  await ctl.recorder.heartbeat().catch(() => undefined);
}

async function skipFeature(
  ctl: RunController,
  feature: FeatureView,
  reason: string,
  actor: string,
  update: (
    f: FeatureView,
    p: { status: 'skipped'; skipReason: string; outcome: 'not_tested'; finished: true },
  ) => Promise<FeatureView>,
) {
  ctl.briefing = null;
  ctl.featureResults = null;
  await update(feature, { status: 'skipped', skipReason: reason, outcome: 'not_tested', finished: true });
  const fb = await ctl.recorder.createFeedback({
    featureId: feature.id,
    scenarioId: null,
    actionId: null,
    attempt: null,
    kind: 'other',
    severity: 'minor',
    body: `Skipped: ${reason}`,
    screenshotKey: null,
    source: 'human',
    state: 'accepted',
    author: actor,
  });
  ctl.emit({ type: 'feedback.updated', feedback: fb });
}

/** AI-suggested findings (§5.22): never submitted unless the reviewer accepts them. */
async function suggestFeedback(
  ctl: RunController,
  feature: FeatureView,
  sc: ScenarioView,
  out: ScenarioOutcome,
  attempt: number,
) {
  const failed = out.verdict.checks.filter((c) => !c.pass);
  if (out.verdict.verdict === 'pass' && !failed.length) return;
  const lines = [
    `“${sc.title}” — AI verdict: ${out.verdict.verdict}.`,
    out.verdict.summary,
    ...failed.map(
      (c) => `• Expected ${JSON.stringify(c.expected)} (${c.kind}) but got ${JSON.stringify(c.actual)}`,
    ),
  ];
  const fb = await ctl.recorder.createFeedback({
    featureId: feature.id,
    scenarioId: sc.id,
    actionId: null,
    attempt,
    kind: out.verdict.verdict === 'blocked' ? 'insufficient' : 'bug',
    severity: 'major',
    body: lines.join('\n'),
    screenshotKey: out.failedActionShot,
    source: 'ai_suggestion',
    state: 'draft',
    author: 'ai',
  });
  ctl.emit({ type: 'feedback.updated', feedback: fb });
}

/** A re-run passed: AI suggestions drafted from the earlier failing attempts no longer apply. */
async function supersedeSuggestions(ctl: RunController, scenarioIds: string[]) {
  const dismissed = await ctl.recorder.dismissSuggestions(scenarioIds);
  for (const feedback of dismissed) ctl.emit({ type: 'feedback.updated', feedback });
  if (dismissed.length) {
    await ctl.recorder.appendEvent('feedback.superseded', { count: dismissed.length });
    ctl.systemLog(`dismissed ${dismissed.length} AI suggestion(s) from earlier attempts: the re-run passed`);
  }
}

/** Waits for the reviewer's decision; aborts with IdleTimeout after N minutes with no viewer (§5.21). */
async function waitDecision(ctl: RunController) {
  const idleMs = ctl.config.review.featureIdleTimeoutMinutes * 60_000;
  const ac = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (ctl.viewers === 0)
      timer = setTimeout(() => {
        ac.abort(new IdleTimeout('idle'));
        ctl.gate.poke();
      }, idleMs);
  };
  const prev = ctl.onViewersChanged;
  ctl.onViewersChanged = (n) => {
    prev?.(n);
    arm();
  };
  arm();
  try {
    return await ctl.gate.waitFeatureDecision(ac.signal);
  } finally {
    if (timer) clearTimeout(timer);
    ctl.onViewersChanged = prev;
  }
}

export type { PlanFeature };
