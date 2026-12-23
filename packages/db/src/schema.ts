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
  ConnectionKind,
  GitProviderKind,
  WorkspaceRole,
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
export const workspaceRole = pgEnum('workspace_role', opts(WorkspaceRole));
export const gitProvider = pgEnum('git_provider', opts(GitProviderKind));
export const connectionKind = pgEnum('connection_kind', opts(ConnectionKind));

// ---------------- Phase 9: identity, workspaces, connections ----------------
export const users = pgTable(
  'users',
  {
    id: id(),
    /** Auth provider (`github`, `google`, `dev`) + its stable account id. */
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    login: text('login').notNull(),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    /** Private: shown to the user only, never sent to third parties. */
    email: text('email'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_provider_account').on(t.provider, t.providerAccountId)],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    personal: boolean('personal').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workspaces_slug').on(t.slug)],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: workspaceRole('role').notNull().default('member'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('workspace_members_pk').on(t.workspaceId, t.userId),
    index('workspace_members_user').on(t.userId),
  ],
);

export const workspaceInvites = pgTable('workspace_invites', {
  id: id(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  role: workspaceRole('role').notNull().default('member'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const repos = pgTable(
  'repos',
  {
    id: id(),
    /** Phase 9: owning workspace (null = legacy GitHub-App repo, access by GitHub permission). */
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: gitProvider('provider').notNull().default('github'),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    defaultBranch: text('default_branch'),
    private: boolean('private'),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    installationId: bigint('installation_id', { mode: 'number' }),
    /** Repos marked trusted may run `auth.setupScript` (§5.25). */
    trusted: boolean('trusted').notNull().default(false),
    /** Config used when the repo has no `.ai-review.yml` or for API-triggered dev runs. */
    defaultConfig: jsonb('default_config'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('repos_owner_name').on(t.provider, t.owner, t.name),
    index('repos_workspace').on(t.workspaceId),
  ],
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

/**
 * Bring-your-own credentials (Phase 9.2): workspace defaults, optionally overridden per repo. The secret is
 * AES-256-GCM encrypted and write-only; `meta` holds non-secret facts (account label, default model…).
 */
export const connections = pgTable(
  'connections',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    repoId: uuid('repo_id').references(() => repos.id, { onDelete: 'cascade' }),
    kind: connectionKind('kind').notNull(),
    label: text('label').notNull().default(''),
    method: text('method').notNull().default('token'),
    secretEncrypted: bytea('secret_encrypted').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: ts('verified_at'),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('connections_workspace').on(t.workspaceId),
    // one default per kind per scope (workspace-wide, or one repo)
    uniqueIndex('connections_scope_kind').on(
      t.workspaceId,
      t.kind,
      sql`coalesce(${t.repoId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
  ],
);

/** Who changed what (Phase 9.6): connections, secrets, trust, members, repos. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorLogin: text('actor_login').notNull(),
    action: text('action').notNull(),
    target: text('target'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [index('audit_workspace_at').on(t.workspaceId, t.at)],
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
  /** Phase 9.5: which provider/model planned the run (`env` = the operator key). */
  aiProvider?: string;
  plannerModel?: string;
  /**
   * Phase 9.8: never write to GitHub for this run (no commit status / check run, no summary comment, no
   * review delivery). For trying the reviewer on old or closed PRs without notifying anyone.
   */
  quiet?: boolean;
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
    /** Phase 9: who started a manual run (null for webhook/API runs). */
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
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
  (t) => [
    index('runs_repo_branch').on(t.repoId, t.branch),
    index('runs_created').on(t.createdAt, t.id),
    index('runs_repo_created').on(t.repoId, t.createdAt),
  ],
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
