import { and, asc, desc, eq, inArray, max, notInArray, sql } from 'drizzle-orm';
import {
  AiVerdict,
  Checklist,
  TERMINAL_RUN_STATUSES,
  type ActionView,
  type AiReviewConfig,
  type DeliveryView,
  type FeatureView,
  type FeedbackView,
  type Plan,
  type PlanSource,
  type RunStatus,
  type RunTrigger,
  type ScenarioView,
} from '@air/shared';
import { randomBytes } from 'node:crypto';
import type { Db } from './client.ts';
import { hashToken } from './secrets.ts';
import * as s from './schema.ts';

export type RunRow = typeof s.runs.$inferSelect;
export type FeatureRow = typeof s.features.$inferSelect;
export type ScenarioRow = typeof s.scenarios.$inferSelect;
export type ActionRow = typeof s.actions.$inferSelect;
export type FeedbackRow = typeof s.feedback.$inferSelect;
export type DeliveryRow = typeof s.deliveries.$inferSelect;
export type SubmissionRow = typeof s.submissions.$inferSelect;
export type RepoRow = typeof s.repos.$inferSelect;
export type GeneratedSpecRow = typeof s.generatedSpecs.$inferSelect;

// ---------------- repos ----------------
export async function upsertRepo(
  db: Db,
  r: {
    owner: string;
    name: string;
    installationId?: number | null;
    provider?: 'github' | 'bitbucket';
    workspaceId?: string | null;
    defaultBranch?: string | null;
    private?: boolean;
    addedBy?: string | null;
  },
): Promise<RepoRow> {
  const set: Partial<typeof s.repos.$inferInsert> = { owner: r.owner };
  if (r.installationId != null) set.installationId = r.installationId;
  if (r.defaultBranch) set.defaultBranch = r.defaultBranch;
  if (r.private != null) set.private = r.private;
  const [row] = await db
    .insert(s.repos)
    .values({
      owner: r.owner,
      name: r.name,
      installationId: r.installationId ?? null,
      provider: r.provider ?? 'github',
      workspaceId: r.workspaceId ?? null,
      defaultBranch: r.defaultBranch ?? null,
      private: r.private ?? false,
      addedBy: r.addedBy ?? null,
    })
    .onConflictDoUpdate({ target: [s.repos.provider, s.repos.owner, s.repos.name], set })
    .returning();
  return row!;
}

export async function findRepo(db: Db, provider: 'github' | 'bitbucket', owner: string, name: string) {
  return db.query.repos.findFirst({
    where: and(eq(s.repos.provider, provider), eq(s.repos.owner, owner), eq(s.repos.name, name)),
  });
}

/** Repos of a workspace, alphabetical. */
export async function listWorkspaceRepos(db: Db, workspaceId: string): Promise<RepoRow[]> {
  return db
    .select()
    .from(s.repos)
    .where(eq(s.repos.workspaceId, workspaceId))
    .orderBy(asc(s.repos.owner), asc(s.repos.name));
}

/** Claims a legacy (workspace-less) repo for a workspace. Never moves a repo between workspaces. */
export async function claimRepo(db: Db, repoId: string, workspaceId: string, addedBy: string) {
  const [row] = await db
    .update(s.repos)
    .set({ workspaceId, addedBy })
    .where(and(eq(s.repos.id, repoId), sql`${s.repos.workspaceId} is null`))
    .returning();
  return row;
}

export async function deleteRepo(db: Db, repoId: string) {
  await db.delete(s.repos).where(eq(s.repos.id, repoId));
}

export async function listRepos(db: Db): Promise<RepoRow[]> {
  return db.select().from(s.repos).orderBy(asc(s.repos.owner), asc(s.repos.name));
}

export async function getRepo(db: Db, id: string): Promise<RepoRow | undefined> {
  return db.query.repos.findFirst({ where: eq(s.repos.id, id) });
}

// ---------------- runs ----------------
export async function createRun(
  db: Db,
  r: {
    repoId: string;
    branch: string;
    headSha: string;
    baseSha?: string | null;
    prNumber?: number | null;
    previewUrl?: string | null;
    trigger: RunTrigger;
    config: AiReviewConfig;
    status?: RunStatus;
    meta?: s.RunMeta;
    createdBy?: string | null;
  },
): Promise<RunRow> {
  const [row] = await db
    .insert(s.runs)
    .values({
      repoId: r.repoId,
      branch: r.branch,
      headSha: r.headSha,
      baseSha: r.baseSha ?? null,
      prNumber: r.prNumber ?? null,
      previewUrl: r.previewUrl ?? null,
      trigger: r.trigger,
      config: r.config,
      status: r.status ?? 'pending_preview',
      meta: r.meta ?? {},
      createdBy: r.createdBy ?? null,
    })
    .returning();
  return row!;
}

export async function getRun(db: Db, id: string): Promise<RunRow | undefined> {
  return db.query.runs.findFirst({ where: eq(s.runs.id, id) });
}

export async function updateRun(
  db: Db,
  id: string,
  patch: Partial<typeof s.runs.$inferInsert>,
): Promise<RunRow> {
  const [row] = await db.update(s.runs).set(patch).where(eq(s.runs.id, id)).returning();
  if (!row) throw new Error(`run ${id} not found`);
  return row;
}

export async function setRunStatus(db: Db, id: string, status: RunStatus, extra: Partial<RunRow> = {}) {
  const patch: Partial<typeof s.runs.$inferInsert> = { status, ...extra };
  if (status === 'running' && !extra.startedAt)
    patch.startedAt = sql`coalesce(${s.runs.startedAt}, now())` as never;
  if (status === 'running') patch.heartbeatAt = new Date(); // a resumed run gets a fresh liveness window
  if (TERMINAL_RUN_STATUSES.includes(status) || status === 'awaiting_review') patch.finishedAt = new Date();
  return updateRun(db, id, patch);
}

export async function addRunUsage(db: Db, id: string, tokensIn: number, tokensOut: number, cost: number) {
  const [row] = await db
    .update(s.runs)
    .set({
      tokensIn: sql`${s.runs.tokensIn} + ${tokensIn}`,
      tokensOut: sql`${s.runs.tokensOut} + ${tokensOut}`,
      costUsd: sql`${s.runs.costUsd} + ${cost}`,
    })
    .where(eq(s.runs.id, id))
    .returning({ costUsd: s.runs.costUsd });
  return row?.costUsd ?? 0;
}

/** Cancel older non-finished runs of the same branch (§5.14). Returns cancelled run ids. */
export async function cancelOlderRuns(
  db: Db,
  repoId: string,
  branch: string,
  exceptId: string,
): Promise<string[]> {
  const rows = await db
    .update(s.runs)
    .set({ status: 'aborted', finishedAt: new Date(), error: 'superseded by a newer push' })
    .where(
      and(
        eq(s.runs.repoId, repoId),
        eq(s.runs.branch, branch),
        sql`${s.runs.id} <> ${exceptId}`,
        notInArray(s.runs.status, [...TERMINAL_RUN_STATUSES, 'awaiting_review']),
      ),
    )
    .returning({ id: s.runs.id });
  return rows.map((r) => r.id);
}

export async function listRuns(db: Db, opts: { limit?: number; status?: RunStatus[]; repoId?: string } = {}) {
  const where = and(
    opts.status?.length ? inArray(s.runs.status, opts.status) : undefined,
    opts.repoId ? eq(s.runs.repoId, opts.repoId) : undefined,
  );
  return db
    .select({ run: s.runs, repo: s.repos })
    .from(s.runs)
    .innerJoin(s.repos, eq(s.repos.id, s.runs.repoId))
    .where(where)
    .orderBy(desc(s.runs.createdAt))
    .limit(opts.limit ?? 100);
}

// ---------------- plans ----------------
export async function savePlan(
  db: Db,
  runId: string,
  plan: Plan,
  source: PlanSource,
  approvedBy?: string,
): Promise<typeof s.plans.$inferSelect> {
  return db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ v: max(s.plans.version) })
      .from(s.plans)
      .where(eq(s.plans.runId, runId));
    const [row] = await tx
      .insert(s.plans)
      .values({
        runId,
        version: (cur?.v ?? 0) + 1,
        source,
        plan,
        approvedBy: approvedBy ?? null,
        approvedAt: approvedBy ? new Date() : null,
      })
      .returning();
    return row!;
  });
}

export async function latestPlan(db: Db, runId: string) {
  return db.query.plans.findFirst({ where: eq(s.plans.runId, runId), orderBy: desc(s.plans.version) });
}

// ---------------- features & scenarios ----------------
/** Materialise feature rows (and first-attempt scenario rows) from an approved plan. Idempotent per run. */
export async function materializePlan(db: Db, runId: string, plan: Plan): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(s.scenarios).where(eq(s.scenarios.runId, runId));
    await tx.delete(s.features).where(eq(s.features.runId, runId));
    const rows = await tx
      .insert(s.features)
      .values(
        plan.features.map((f, i) => ({
          runId,
          planFeatureId: f.id,
          ord: i,
          title: f.title,
          checklist: f.reviewerChecklist.map((item) => ({ item, state: 'unset' as const })),
          clickupTaskIds: f.clickupTaskIds,
        })),
      )
      .returning();
    const byPlanId = new Map(rows.map((r) => [r.planFeatureId, r.id]));
    if (plan.scenarios.length)
      await tx.insert(s.scenarios).values(
        plan.scenarios.map((sc, i) => ({
          runId,
          featureId: byPlanId.get(sc.featureId) ?? null,
          attempt: 1,
          planScenarioId: sc.id,
          ord: i,
          title: sc.title,
        })),
      );
  });
}

export async function listFeatures(db: Db, runId: string): Promise<FeatureRow[]> {
  return db.select().from(s.features).where(eq(s.features.runId, runId)).orderBy(asc(s.features.ord));
}

export async function updateFeature(db: Db, id: string, patch: Partial<typeof s.features.$inferInsert>) {
  const [row] = await db.update(s.features).set(patch).where(eq(s.features.id, id)).returning();
  if (!row) throw new Error(`feature ${id} not found`);
  return row;
}

export async function listScenarios(db: Db, runId: string): Promise<ScenarioRow[]> {
  return db
    .select()
    .from(s.scenarios)
    .where(eq(s.scenarios.runId, runId))
    .orderBy(asc(s.scenarios.ord), asc(s.scenarios.attempt));
}

export async function insertScenario(db: Db, v: typeof s.scenarios.$inferInsert): Promise<ScenarioRow> {
  const [row] = await db.insert(s.scenarios).values(v).returning();
  return row!;
}

export async function updateScenario(db: Db, id: string, patch: Partial<typeof s.scenarios.$inferInsert>) {
  const [row] = await db.update(s.scenarios).set(patch).where(eq(s.scenarios.id, id)).returning();
  if (!row) throw new Error(`scenario ${id} not found`);
  return row;
}

// ---------------- actions & events ----------------
export async function insertAction(db: Db, v: typeof s.actions.$inferInsert): Promise<ActionRow> {
  const [row] = await db.insert(s.actions).values(v).returning();
  return row!;
}

export async function updateAction(db: Db, id: string, patch: Partial<typeof s.actions.$inferInsert>) {
  const [row] = await db.update(s.actions).set(patch).where(eq(s.actions.id, id)).returning();
  return row;
}

export async function listActions(db: Db, scenarioIds: string[]): Promise<ActionRow[]> {
  if (!scenarioIds.length) return [];
  return db
    .select()
    .from(s.actions)
    .where(inArray(s.actions.scenarioId, scenarioIds))
    .orderBy(asc(s.actions.scenarioId), asc(s.actions.seq));
}

export async function appendEvent(
  db: Db,
  runId: string,
  type: string,
  payload: unknown = {},
  actor?: string | null,
) {
  await db.insert(s.events).values({ runId, type, payload: payload ?? {}, actor: actor ?? null });
}

export async function listEvents(db: Db, runId: string, types?: string[]) {
  return db
    .select()
    .from(s.events)
    .where(and(eq(s.events.runId, runId), types?.length ? inArray(s.events.type, types) : undefined))
    .orderBy(asc(s.events.id));
}

// ---------------- feedback ----------------
export async function insertFeedback(db: Db, v: typeof s.feedback.$inferInsert): Promise<FeedbackRow> {
  const [row] = await db.insert(s.feedback).values(v).returning();
  return row!;
}

export async function updateFeedback(db: Db, id: string, patch: Partial<typeof s.feedback.$inferInsert>) {
  const [row] = await db
    .update(s.feedback)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(s.feedback.id, id))
    .returning();
  return row;
}

export async function deleteFeedback(db: Db, id: string) {
  const [row] = await db.delete(s.feedback).where(eq(s.feedback.id, id)).returning();
  return row;
}

export async function listFeedback(db: Db, runId: string): Promise<FeedbackRow[]> {
  return db.select().from(s.feedback).where(eq(s.feedback.runId, runId)).orderBy(asc(s.feedback.createdAt));
}

// ---------------- submissions ----------------
export async function latestSubmission(db: Db, runId: string) {
  return db.query.submissions.findFirst({
    where: eq(s.submissions.runId, runId),
    orderBy: desc(s.submissions.version),
  });
}

/** Inserts the immutable submission (version = previous + 1) and its delivery rows in one transaction. */
export async function createSubmission(
  db: Db,
  v: { runId: string; submittedBy: string; overallComment: string | null; payload: unknown },
  targets: {
    target: DeliveryRow['target'];
    targetRef: string;
    externalData?: s.DeliveryExternal;
    externalId?: string | null;
    externalUrl?: string | null;
    status?: DeliveryRow['status'];
    lastError?: string | null;
  }[],
): Promise<{ submission: SubmissionRow; deliveries: DeliveryRow[] }> {
  return db.transaction(async (tx) => {
    const [prev] = await tx
      .select({ v: max(s.submissions.version) })
      .from(s.submissions)
      .where(eq(s.submissions.runId, v.runId));
    const [submission] = await tx
      .insert(s.submissions)
      .values({ ...v, version: (prev?.v ?? 0) + 1 })
      .returning();
    const deliveries = targets.length
      ? await tx
          .insert(s.deliveries)
          .values(targets.map((t) => ({ ...t, submissionId: submission!.id })))
          .returning()
      : [];
    return { submission: submission!, deliveries };
  });
}

export async function getSubmission(db: Db, id: string) {
  return db.query.submissions.findFirst({ where: eq(s.submissions.id, id) });
}

export async function getDelivery(db: Db, id: string) {
  return db.query.deliveries.findFirst({ where: eq(s.deliveries.id, id) });
}

export async function getFeedback(db: Db, id: string) {
  return db.query.feedback.findFirst({ where: eq(s.feedback.id, id) });
}

export async function listDeliveries(db: Db, submissionId: string): Promise<DeliveryRow[]> {
  return db.select().from(s.deliveries).where(eq(s.deliveries.submissionId, submissionId));
}

export async function updateDelivery(db: Db, id: string, patch: Partial<typeof s.deliveries.$inferInsert>) {
  const [row] = await db
    .update(s.deliveries)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(s.deliveries.id, id))
    .returning();
  return row;
}

// ---------------- view mappers (DB row → shared view) ----------------
export function toFeatureView(r: FeatureRow): FeatureView {
  return {
    id: r.id,
    planFeatureId: r.planFeatureId,
    ord: r.ord,
    title: r.title,
    status: r.status,
    attempts: r.attempts,
    outcome: r.outcome,
    checklist: Checklist.parse(r.checklist),
    clickupTaskIds: r.clickupTaskIds,
    skipReason: r.skipReason,
  };
}

export function toScenarioView(r: ScenarioRow): ScenarioView {
  return {
    id: r.id,
    featureId: r.featureId,
    planScenarioId: r.planScenarioId,
    attempt: r.attempt,
    ord: r.ord,
    title: r.title,
    status: r.status,
    aiVerdict: r.aiVerdict ? AiVerdict.parse(r.aiVerdict) : null,
    humanVerdict: r.humanVerdict,
    humanNote: r.humanNote,
  };
}

export function toActionView(r: ActionRow): ActionView {
  return {
    id: r.id,
    scenarioId: r.scenarioId,
    seq: r.seq,
    tool: r.tool,
    args: r.args,
    reason: r.reason,
    risk: r.risk,
    targetLabel: r.targetLabel,
    requiresApproval: r.requiresApproval,
  };
}

export function toFeedbackView(r: FeedbackRow): FeedbackView {
  return {
    id: r.id,
    runId: r.runId,
    featureId: r.featureId,
    scenarioId: r.scenarioId,
    actionId: r.actionId,
    attempt: r.attempt,
    kind: r.kind,
    severity: r.severity,
    body: r.body,
    checklistItem: r.checklistItem,
    screenshotKey: r.screenshotKey,
    videoTsMs: r.videoTsMs,
    source: r.source,
    state: r.state,
    author: r.author,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toDeliveryView(r: DeliveryRow): DeliveryView {
  return {
    id: r.id,
    submissionId: r.submissionId,
    target: r.target,
    targetRef: r.targetRef,
    status: r.status,
    externalUrl: r.externalUrl,
    attempts: r.attempts,
    lastError: r.lastError,
    updatedAt: r.updatedAt.toISOString(),
  };
}

// ---------------- GitHub plumbing ----------------
/** Returns false when this delivery id was seen before (duplicate webhook). */
export async function recordWebhookDelivery(db: Db, deliveryId: string, event: string): Promise<boolean> {
  const rows = await db
    .insert(s.webhookDeliveries)
    .values({ deliveryId, event })
    .onConflictDoNothing()
    .returning();
  return rows.length > 0;
}

export async function getRepoByName(db: Db, owner: string, name: string): Promise<RepoRow | undefined> {
  return db.query.repos.findFirst({ where: and(eq(s.repos.owner, owner), eq(s.repos.name, name)) });
}

export async function updateRepo(
  db: Db,
  id: string,
  patch: Partial<typeof s.repos.$inferInsert>,
): Promise<RepoRow> {
  const [row] = await db.update(s.repos).set(patch).where(eq(s.repos.id, id)).returning();
  if (!row) throw new Error(`repo ${id} not found`);
  return row;
}

/** Newest run of a repo for a commit, optionally restricted to statuses. */
export async function findRunBySha(
  db: Db,
  repoId: string,
  headSha: string,
  statuses?: RunStatus[],
): Promise<RunRow | undefined> {
  const [row] = await db
    .select()
    .from(s.runs)
    .where(
      and(
        eq(s.runs.repoId, repoId),
        eq(s.runs.headSha, headSha),
        statuses?.length ? inArray(s.runs.status, statuses) : undefined,
      ),
    )
    .orderBy(desc(s.runs.createdAt))
    .limit(1);
  return row;
}

// ---------------- API tokens ----------------
/** Creates a repo-scoped API token; the plaintext is returned once and only its hash is stored. */
export async function createApiToken(db: Db, repoId: string, label: string): Promise<string> {
  const token = `air_${randomBytes(24).toString('base64url')}`;
  await db.insert(s.apiTokens).values({ repoId, label, tokenHash: hashToken(token) });
  return token;
}

export async function repoForApiToken(db: Db, token: string): Promise<RepoRow | undefined> {
  const [row] = await db
    .update(s.apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(s.apiTokens.tokenHash, hashToken(token)))
    .returning({ repoId: s.apiTokens.repoId });
  return row ? getRepo(db, row.repoId) : undefined;
}

// ---------------- generated specs (Phase 7) ----------------
/** Replaces the run's generated specs (one row per scenario) in one transaction. */
export async function replaceGeneratedSpecs(
  db: Db,
  runId: string,
  rows: Omit<typeof s.generatedSpecs.$inferInsert, 'id' | 'createdAt'>[],
): Promise<GeneratedSpecRow[]> {
  return db.transaction(async (tx) => {
    const ids = (
      await tx.select({ id: s.scenarios.id }).from(s.scenarios).where(eq(s.scenarios.runId, runId))
    ).map((r) => r.id);
    if (ids.length) await tx.delete(s.generatedSpecs).where(inArray(s.generatedSpecs.scenarioId, ids));
    if (!rows.length) return [];
    return tx.insert(s.generatedSpecs).values(rows).returning();
  });
}

export async function listGeneratedSpecs(db: Db, runId: string) {
  const rows = await db
    .select({ spec: s.generatedSpecs, planScenarioId: s.scenarios.planScenarioId, title: s.scenarios.title })
    .from(s.generatedSpecs)
    .innerJoin(s.scenarios, eq(s.scenarios.id, s.generatedSpecs.scenarioId))
    .where(eq(s.scenarios.runId, runId))
    .orderBy(asc(s.scenarios.ord));
  return rows.map((r) => ({
    id: r.spec.id,
    scenarioId: r.spec.scenarioId,
    planScenarioId: r.planScenarioId,
    title: r.title,
    path: r.spec.path,
    code: r.spec.code,
    verified: r.spec.verified,
    verifyOutput: r.spec.verifyOutput,
    prUrl: r.spec.prUrl,
    createdAt: r.spec.createdAt.toISOString(),
  }));
}

export async function setGeneratedSpecsPr(db: Db, ids: string[], prUrl: string) {
  if (ids.length) await db.update(s.generatedSpecs).set({ prUrl }).where(inArray(s.generatedSpecs.id, ids));
}

// ---------------- operability (§5.26) ----------------
/**
 * Runs a worker owns (`running`/`paused`) whose last heartbeat — or start, if none yet — is older than
 * `olderThanMs`. The worker beats every 15 s, so 2 minutes means it is gone.
 */
export async function listStaleRuns(db: Db, olderThanMs: number): Promise<RunRow[]> {
  const cutoff = new Date(Date.now() - olderThanMs);
  return db
    .select()
    .from(s.runs)
    .where(
      and(
        inArray(s.runs.status, ['running', 'paused']),
        sql`coalesce(${s.runs.heartbeatAt}, ${s.runs.startedAt}, ${s.runs.createdAt}) < ${cutoff}`,
      ),
    );
}

/** Readiness probe: one round trip to Postgres. */
export async function ping(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
