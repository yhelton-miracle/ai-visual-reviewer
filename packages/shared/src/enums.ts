import { z } from 'zod';

export const RunStatus = z.enum([
  'pending_preview',
  'planning',
  'awaiting_plan_approval',
  'queued',
  'running',
  'paused',
  'awaiting_review',
  'completed',
  'failed',
  'aborted',
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['completed', 'failed', 'aborted'];

export const GateMode = z.enum([
  'playing',
  'paused',
  'stepping',
  'awaiting_approval',
  'awaiting_human',
  'takeover',
  'briefing',
  'feature_review',
  'aborted',
]);
export type GateMode = z.infer<typeof GateMode>;

export const Risk = z.enum(['low', 'medium', 'high']);
export type Risk = z.infer<typeof Risk>;

export const ScenarioStatus = z.enum(['pending', 'running', 'passed', 'failed', 'blocked', 'skipped']);
export type ScenarioStatus = z.infer<typeof ScenarioStatus>;

export const FeatureStatus = z.enum([
  'pending',
  'briefing',
  'testing',
  'reviewing',
  'done',
  'skipped',
  'not_tested',
]);
export type FeatureStatus = z.infer<typeof FeatureStatus>;

export const FeatureOutcome = z.enum(['accepted', 'changes_requested', 'not_tested']);
export type FeatureOutcome = z.infer<typeof FeatureOutcome>;

export const ChecklistState = z.enum(['confirmed', 'not_confirmed', 'na', 'unset']);
export type ChecklistState = z.infer<typeof ChecklistState>;

export const AiVerdictKind = z.enum(['pass', 'fail', 'blocked']);
export type AiVerdictKind = z.infer<typeof AiVerdictKind>;

export const HumanVerdict = z.enum(['pass', 'fail']);
export type HumanVerdict = z.infer<typeof HumanVerdict>;

export const FeedbackKind = z.enum(['not_implemented', 'insufficient', 'bug', 'ux', 'question', 'other']);
export type FeedbackKind = z.infer<typeof FeedbackKind>;

export const Severity = z.enum(['blocker', 'major', 'minor']);
export type Severity = z.infer<typeof Severity>;

export const FeedbackSource = z.enum(['human', 'ai_suggestion']);
export type FeedbackSource = z.infer<typeof FeedbackSource>;

export const FeedbackState = z.enum(['draft', 'accepted', 'dismissed']);
export type FeedbackState = z.infer<typeof FeedbackState>;

export const DeliveryTarget = z.enum(['github', 'clickup', 'slack']);
export type DeliveryTarget = z.infer<typeof DeliveryTarget>;

export const DeliveryStatus = z.enum(['pending', 'sent', 'failed', 'skipped']);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const ActionDecision = z.enum(['auto', 'approved', 'rejected']);
export type ActionDecision = z.infer<typeof ActionDecision>;

export const RunTrigger = z.enum(['webhook', 'api', 'manual']);
export type RunTrigger = z.infer<typeof RunTrigger>;

export const PlanSource = z.enum(['ai', 'human']);
export type PlanSource = z.infer<typeof PlanSource>;

/** Default severity for a feedback kind (§5.22). */
export function defaultSeverity(kind: FeedbackKind): Severity {
  return kind === 'not_implemented' || kind === 'bug' ? 'major' : 'minor';
}

export const JOB_NAMES = {
  planRun: 'plan_run',
  executeRun: 'execute_run',
  generateSpecs: 'generate_specs',
  deliverSubmission: 'deliver_submission',
} as const;

/** Dashboard permission on a run's repo: viewers watch, reviewers control (repo write access). */
export const ViewerRole = z.enum(['viewer', 'reviewer']);
export type ViewerRole = z.infer<typeof ViewerRole>;

/** Phase 9 tenancy: viewers watch; members run and review; admins manage; owners also delete. */
export const WorkspaceRole = z.enum(['owner', 'admin', 'member', 'viewer']);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;
const RANK: Record<WorkspaceRole, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const roleAtLeast = (r: WorkspaceRole | null | undefined, need: WorkspaceRole) =>
  !!r && RANK[r] >= RANK[need];
/** The run-level permission a workspace role grants. */
export const viewerRoleFor = (r: WorkspaceRole): ViewerRole =>
  roleAtLeast(r, 'member') ? 'reviewer' : 'viewer';

/** Git hosting providers (Bitbucket is reserved: same interface, not implemented yet). */
export const GitProviderKind = z.enum(['github', 'bitbucket']);
export type GitProviderKind = z.infer<typeof GitProviderKind>;

/** Credentials a workspace (or one repo) can bring (Phase 9.2). */
export const AiProviderKind = z.enum([
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
  // Phase 9.8: the user's own subscription through a CLI signed in on the worker's machine.
  'claude_cli',
  'codex_cli',
]);
export type AiProviderKind = z.infer<typeof AiProviderKind>;
export const ConnectionKind = z.enum([
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
  'claude_cli',
  'codex_cli',
  'github',
  'gh_cli',
  'bitbucket',
  'slack',
  'clickup',
]);
export type ConnectionKind = z.infer<typeof ConnectionKind>;
export const isAiKind = (k: ConnectionKind): k is AiProviderKind =>
  (AiProviderKind.options as string[]).includes(k);
/** Phase 9.8: connections that use an account signed in to a CLI on this machine (no stored secret). */
export const LOCAL_CLI_KINDS = ['claude_cli', 'codex_cli', 'gh_cli'] as const;
export type LocalCliKind = (typeof LOCAL_CLI_KINDS)[number];
export const isLocalCliKind = (k: string): k is LocalCliKind =>
  (LOCAL_CLI_KINDS as readonly string[]).includes(k);

/** Job payloads (pg-boss). */
export const RunJob = z.object({ runId: z.uuid() });
export type RunJob = z.infer<typeof RunJob>;
export const SubmissionJob = z.object({ submissionId: z.uuid() });
export type SubmissionJob = z.infer<typeof SubmissionJob>;
