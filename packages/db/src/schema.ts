import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ActionDecision,
  DeliveryStatus,
  DeliveryTarget,
  FeatureOutcome,
  FeatureStatus,
  FeedbackKind,
  FeedbackSource,
  FeedbackState,
  HumanVerdict,
  type SpecsState,
  PlanSource,
  Risk,
  RunStatus,
  RunTrigger,
  ScenarioStatus,
  Severity,
  type AiVerdict,
  type ChecklistItem,
} from '@air/shared';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () => uuid('id').primaryKey().defaultRandom();
/** zod enum options → the non-empty tuple pgEnum expects. */
const opts = <T extends string>(e: { options: T[] }) => e.options as [T, ...T[]];

export const runStatus = pgEnum('run_status', opts(RunStatus));
export const runTrigger = pgEnum('run_trigger', opts(RunTrigger));
export const planSource = pgEnum('plan_source', opts(PlanSource));
export const featureStatus = pgEnum('feature_status', opts(FeatureStatus));
export const featureOutcome = pgEnum('feature_outcome', opts(FeatureOutcome));
export const scenarioStatus = pgEnum('scenario_status', opts(ScenarioStatus));
export const humanVerdict = pgEnum('human_verdict', opts(HumanVerdict));
export const risk = pgEnum('risk', opts(Risk));
export const actionDecision = pgEnum('action_decision', opts(ActionDecision));
export const feedbackKind = pgEnum('feedback_kind', opts(FeedbackKind));
export const severity = pgEnum('severity', opts(Severity));
export const feedbackSource = pgEnum('feedback_source', opts(FeedbackSource));
export const feedbackState = pgEnum('feedback_state', opts(FeedbackState));
export const deliveryTarget = pgEnum('delivery_target', opts(DeliveryTarget));
export const deliveryStatus = pgEnum('delivery_status', opts(DeliveryStatus));

export const repos = pgTable(
  'repos',
  {
    id: id(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    installationId: bigint('installation_id', { mode: 'number' }),
    /** Repos marked trusted may run `auth.setupScript` (§5.25). */
    trusted: boolean('trusted').notNull().default(false),
    /** Config used when the repo has no `.ai-review.yml` or for API-triggered dev runs. */
    defaultConfig: jsonb('default_config'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('repos_owner_name').on(t.owner, t.name)],
);

export const repoSecrets = pgTable(
  'repo_secrets',
  {
    id: id(),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    valueEncrypted: bytea('value_encrypted').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('repo_secrets_repo_name').on(t.repoId, t.name)],
);

/** Repo-scoped API tokens for `POST /api/runs` (stored as SHA-256 hashes). */
export const apiTokens = pgTable('api_tokens', {
  id: id(),
  repoId: uuid('repo_id')
    .notNull()
    .references(() => repos.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
});

export const webhookDeliveries = pgTable('webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  event: text('event').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
});

export interface RunMeta {
  prTitle?: string;
  prBody?: string;
  commitMessages?: string[];
  changedFiles?: { path: string; status: string; kind?: string }[];
  routeHints?: string[];
  warnings?: string[];
  clickupTaskIds?: string[];
  fromFeatureId?: string;
  baseBranch?: string;
  /** Planner's summary of the diff (shown on the plan page). */
  planSummary?: string;
  /** Files whose diffs were cut to fit the planner's budget. */
  truncatedFiles?: string[];
  /** Phase 7 "Generate regression specs" progress. */
  specs?: SpecsState;
}

export const runs = pgTable(
  'runs',
  {
    id: id(),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    branch: text('branch').notNull(),
    headSha: text('head_sha').notNull(),
    baseSha: text('base_sha'),
    prNumber: integer('pr_number'),
    previewUrl: text('preview_url'),
    status: runStatus('status').notNull().default('pending_preview'),
    checkRunId: bigint('check_run_id', { mode: 'number' }),
    trigger: runTrigger('trigger').notNull(),
    config: jsonb('config').notNull(),
    meta: jsonb('meta').$type<RunMeta>().notNull().default({}),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    heartbeatAt: ts('heartbeat_at'),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 10, scale: 4, mode: 'number' }).notNull().default(0),
    error: text('error'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('runs_repo_branch').on(t.repoId, t.branch), index('runs_created').on(t.createdAt)],
);

export const plans = pgTable(
  'plans',
  {
    id: id(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    source: planSource('source').notNull(),
    plan: jsonb('plan').notNull(),
    approvedBy: text('approved_by'),
    approvedAt: ts('approved_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('plans_run_version').on(t.runId, t.version)],
);

export const features = pgTable(
  'features',
  {
    id: id(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    planFeatureId: text('plan_feature_id').notNull(),
    ord: integer('ord').notNull(),
    title: text('title').notNull(),
    status: featureStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    outcome: featureOutcome('outcome'),
    checklist: jsonb('checklist').$type<ChecklistItem[]>().notNull().default([]),
    clickupTaskIds: text('clickup_task_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    skipReason: text('skip_reason'),
    briefingAckBy: text('briefing_ack_by'),
    briefingAckAt: ts('briefing_ack_at'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('features_run_plan_feature').on(t.runId, t.planFeatureId)],
);

export const scenarios = pgTable(
  'scenarios',
  {
    id: id(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    featureId: uuid('feature_id').references(() => features.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull().default(1),
    planScenarioId: text('plan_scenario_id').notNull(),
    ord: integer('ord').notNull(),
    title: text('title').notNull(),
    status: scenarioStatus('status').notNull().default('pending'),
    aiVerdict: jsonb('ai_verdict').$type<AiVerdict>(),
    humanVerdict: humanVerdict('human_verdict'),
    humanNote: text('human_note'),
    traceKey: text('trace_key'),
    videoKey: text('video_key'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('scenarios_run').on(t.runId)],
);

export const actions = pgTable(
  'actions',
  {
    id: id(),
    scenarioId: uuid('scenario_id')
      .notNull()
      .references(() => scenarios.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    tool: text('tool').notNull(),
    args: jsonb('args').notNull(),
    reason: text('reason').notNull().default(''),
    risk: risk('risk').notNull().default('low'),
    targetLabel: text('target_label'),
    locator: text('locator'),
    requiresApproval: boolean('requires_approval').notNull().default(false),
    decision: actionDecision('decision'),
    decidedBy: text('decided_by'),
    rejectReason: text('reject_reason'),
    duringTakeover: boolean('during_takeover').notNull().default(false),
    ok: boolean('ok'),
    error: text('error'),
    result: jsonb('result'),
    shotBeforeKey: text('shot_before_key'),
    shotAfterKey: text('shot_after_key'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('actions_scenario_seq').on(t.scenarioId, t.seq)],
);

export const events = pgTable(
  'events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    ts: ts('ts').notNull().defaultNow(),
    type: text('type').notNull(),
    actor: text('actor'),
    payload: jsonb('payload').notNull().default({}),
  },
  (t) => [index('events_run_ts').on(t.runId, t.ts)],
);

export const feedback = pgTable(
  'feedback',
  {
    id: id(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    featureId: uuid('feature_id').references(() => features.id, { onDelete: 'set null' }),
    scenarioId: uuid('scenario_id').references(() => scenarios.id, { onDelete: 'set null' }),
    actionId: uuid('action_id').references(() => actions.id, { onDelete: 'set null' }),
    attempt: integer('attempt'),
    kind: feedbackKind('kind').notNull(),
    severity: severity('severity').notNull(),
    body: text('body').notNull(),
    checklistItem: text('checklist_item'),
    screenshotKey: text('screenshot_key'),
    videoTsMs: integer('video_ts_ms'),
    source: feedbackSource('source').notNull().default('human'),
    state: feedbackState('state').notNull().default('accepted'),
    author: text('author').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('feedback_run').on(t.runId)],
);

export const submissions = pgTable(
  'submissions',
  {
    id: id(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    submittedBy: text('submitted_by').notNull(),
    submittedAt: ts('submitted_at').notNull().defaultNow(),
    overallComment: text('overall_comment'),
    payload: jsonb('payload').notNull(),
  },
  (t) => [uniqueIndex('submissions_run_version').on(t.runId, t.version)],
);

export interface DeliveryExternal {
  /** Slack: parent ts + per-feature reply ts; ClickUp: comment id; GitHub: comment/review id. */
  parentTs?: string;
  replyTs?: Record<string, string>;
  commentId?: string;
  reviewId?: number;
  channel?: string;
}

export const deliveries = pgTable(
  'deliveries',
  {
    id: id(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'cascade' }),
    target: deliveryTarget('target').notNull(),
    targetRef: text('target_ref').notNull(),
    status: deliveryStatus('status').notNull().default('pending'),
    externalId: text('external_id'),
    externalData: jsonb('external_data').$type<DeliveryExternal>().notNull().default({}),
    externalUrl: text('external_url'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('deliveries_submission').on(t.submissionId)],
);

export const generatedSpecs = pgTable('generated_specs', {
  id: id(),
  scenarioId: uuid('scenario_id')
    .notNull()
    .references(() => scenarios.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  code: text('code').notNull(),
  verified: boolean('verified').notNull().default(false),
  verifyOutput: text('verify_output'),
  prUrl: text('pr_url'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
