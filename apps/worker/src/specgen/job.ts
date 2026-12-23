import {
  getRepo,
  getRun,
  listActions,
  listFeatures,
  listScenarios,
  loadRepoSecrets,
  replaceGeneratedSpecs,
  setGeneratedSpecsPr,
  updateRun,
  type ActionRow,
  type RunRow,
} from '@air/db';
import {
  escapeMd,
  hasPlaywrightConfig,
  openSpecsPullRequest,
  PLAYWRIGHT_CONFIG_SUGGESTION,
} from '@air/github';
import { eligibleForSpecs, type AiReviewConfig, type SpecsState } from '@air/shared';
import { gitAccessFor, repoAccess, resolveInside, type JobDeps } from '../jobs.ts';
import { checkout, type Checkout } from '../repo/checkout.ts';
import { generateSpec, type GeneratedSpec, type SpecAction } from './codegen.ts';
import { verifySpecs, type SpecVerdict } from './verify.ts';

export interface SpecsJobHooks {
  /** Tests: the repo checkout and setup-script resolution used by `runExecuteJob`. */
  resolveSetup?: (run: RunRow) => Promise<{ path?: string; dispose?: () => Promise<void> }>;
}

export const toSpecAction = (a: ActionRow): SpecAction => ({
  tool: a.tool,
  args: a.args,
  locator: a.locator,
  targetLabel: a.targetLabel,
  ok: a.ok,
  decision: a.decision,
  duringTakeover: a.duringTakeover,
  result: a.result,
});

export function specsBranch(headSha: string) {
  return `ai-review/specs-${headSha.slice(0, 7)}`;
}

export function renderSpecsPrBody(p: {
  runUrl: string;
  branch: string;
  specs: (GeneratedSpec & { title: string; verdict: SpecVerdict | undefined })[];
  skipped: string[];
  suggestConfig: boolean;
}): string {
  const rows = p.specs.map(
    (s) =>
      `| ${s.verdict?.passed ? '✅' : '⚠️'} | \`${s.path.replace(/`/g, '')}\` | ${escapeMd(s.title)} | ${s.todos || ''} |`,
  );
  return [
    `Regression specs generated from an approved [AI visual review run](${p.runUrl}) of \`${p.branch.replace(/`/g, '')}\`.`,
    '',
    'Each spec replays the steps a reviewer approved, using the locators recorded during the run, and asserts only the checks that passed. They were verified headless against the same preview before this PR was opened.',
    '',
    '| Verified | File | Scenario | TODOs |',
    '| --- | --- | --- | --- |',
    ...rows,
    ...(p.skipped.length
      ? ['', `Not included (failed verification): ${p.skipped.map(escapeMd).join(', ')}`]
      : []),
    '',
    'Specs that fill secrets read them from `process.env` (e.g. `TEST_USER_EMAIL`). Specs that need a login expect your Playwright setup to provide a `storageState`.',
    ...(p.suggestConfig
      ? [
          '',
          '<details><summary>No Playwright config found: suggested <code>playwright.config.ts</code></summary>',
          '',
          '```ts',
          PLAYWRIGHT_CONFIG_SUGGESTION,
          '```',
          '',
          '</details>',
        ]
      : []),
    '',
    '<!-- ai-visual-review:specs -->',
  ].join('\n');
}

/**
 * generate_specs (Phase 7): deterministic codegen from the stored actions of every human-approved
 * scenario → headless verification against the preview → `generated_specs` rows → PR with only the
 * verified spec files into the tested branch. Progress is kept in `runs.meta.specs`.
 */
export async function runSpecsJob(d: JobDeps, runId: string, hooks: SpecsJobHooks = {}): Promise<SpecsState> {
  const run = await getRun(d.db, runId);
  const repo = run && (await getRepo(d.db, run.repoId));
  if (!run || !repo) throw new Error(`run ${runId} not found`);
  const config = run.config as AiReviewConfig;
  const prev = run.meta.specs;
  let state: SpecsState = {
    ...(prev?.requestedBy ? { requestedBy: prev.requestedBy } : {}),
    status: 'generating',
    startedAt: new Date().toISOString(),
  };
  const save = async (patch: Partial<SpecsState>) => {
    state = { ...state, ...patch };
    const fresh = await getRun(d.db, runId);
    await updateRun(d.db, runId, { meta: { ...(fresh?.meta ?? run.meta), specs: state } });
  };
  await save({});

  let co: Checkout | null = null;
  let disposeSetup: (() => Promise<void>) | undefined;
  try {
    if (!run.previewUrl) throw new Error('The run has no preview URL');
    const [scenarios, features] = await Promise.all([listScenarios(d.db, runId), listFeatures(d.db, runId)]);
    const outcomes = new Map(features.map((f) => [f.id, f.outcome]));
    const featureTitle = new Map(features.map((f) => [f.id, f.title]));
    const chosen = eligibleForSpecs(scenarios, outcomes).sort((a, b) => a.ord - b.ord);
    if (!chosen.length) throw new Error('No human-approved scenarios to turn into specs');
    const actions = await listActions(
      d.db,
      chosen.map((s) => s.id),
    );
    const authNote = Boolean(config.auth.setupScript);
    const specs = chosen.map((s) => ({
      scenarioId: s.id,
      title: s.title,
      ...generateSpec(
        {
          planScenarioId: s.planScenarioId,
          title: s.title,
          featureTitle: s.featureId ? (featureTitle.get(s.featureId) ?? null) : null,
          actions: actions.filter((a) => a.scenarioId === s.id).map(toSpecAction),
        },
        { outputDir: config.specs.outputDir, authNote },
      ),
    }));
    await save({ status: 'verifying', total: specs.length });

    // Same auth as the run: the setup script runs only for trusted repos (§5.25).
    let setupScriptPath: string | undefined;
    if (hooks.resolveSetup) {
      const r = await hooks.resolveSetup(run);
      setupScriptPath = r.path;
      disposeSetup = r.dispose;
    } else if (config.auth.setupScript && repo.trusted && d.allowSetupScripts !== false) {
      const { cloneUrl, token } = await repoAccess(d, repo);
      co = await checkout({
        cloneUrl,
        token,
        headSha: run.headSha,
        baseBranch: config.app.baseBranch,
      });
      setupScriptPath = resolveInside(co.dir, config.auth.setupScript);
    }
    const secrets = await loadRepoSecrets(d.db, repo.id, d.secretsKey);
    const verdicts = await verifySpecs(specs, {
      previewUrl: run.previewUrl,
      ...(setupScriptPath ? { setupScriptPath } : {}),
      secrets,
      allowedOrigins: config.allowedOrigins,
      ...(d.netGuard ? { netGuard: d.netGuard } : {}),
    });
    const byId = new Map(verdicts.map((v) => [v.planScenarioId, v]));
    const rows = await replaceGeneratedSpecs(
      d.db,
      runId,
      specs.map((s) => ({
        scenarioId: s.scenarioId,
        path: s.path,
        code: s.code,
        verified: byId.get(s.planScenarioId)?.passed ?? false,
        verifyOutput: byId.get(s.planScenarioId)?.output ?? null,
      })),
    );
    const verified = rows.filter((r) => r.verified);
    await save({ verified: verified.length });

    // Deliver: only verified specs, only through the GitHub App, never overwriting the repo's config.
    if (!verified.length) {
      await save({
        status: 'done',
        prSkipped: 'No spec passed verification',
        finishedAt: new Date().toISOString(),
      });
      return state;
    }
    const access = await gitAccessFor(d, repo).catch(() => null);
    if (!access) {
      await save({
        status: 'done',
        prSkipped: 'GitHub is not connected (GitHub App or a GitHub connection)',
        finishedAt: new Date().toISOString(),
      });
      return state;
    }
    await save({ status: 'delivering' });
    const octo = access.octo;
    const suggestConfig = !(await hasPlaywrightConfig(octo, repo.owner, repo.name, run.headSha));
    const branch = specsBranch(run.headSha);
    const verifiedIds = new Set(verified.map((r) => r.scenarioId));
    const pr = await openSpecsPullRequest(octo, {
      owner: repo.owner,
      repo: repo.name,
      baseBranch: run.branch,
      headSha: run.headSha,
      branch,
      files: specs
        .filter((s) => verifiedIds.has(s.scenarioId))
        .map((s) => ({ path: s.path, content: s.code })),
      title: `test: AI-generated regression specs for ${run.branch}`,
      body: renderSpecsPrBody({
        runUrl: `${d.dashboardUrl}/runs/${runId}/report`,
        branch: run.branch,
        specs: specs
          .filter((s) => verifiedIds.has(s.scenarioId))
          .map((s) => ({ ...s, verdict: byId.get(s.planScenarioId) })),
        skipped: specs.filter((s) => !verifiedIds.has(s.scenarioId)).map((s) => s.planScenarioId),
        suggestConfig,
      }),
    });
    await setGeneratedSpecsPr(
      d.db,
      verified.map((r) => r.id),
      pr.url,
    );
    await save({
      status: 'done',
      prUrl: pr.url,
      branch,
      configSuggested: suggestConfig,
      finishedAt: new Date().toISOString(),
    });
    return state;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await save({ status: 'failed', error: msg.slice(0, 500), finishedAt: new Date().toISOString() });
    throw e;
  } finally {
    await disposeSetup?.();
    await co?.dispose();
  }
}
