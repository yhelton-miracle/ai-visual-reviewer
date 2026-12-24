import {
  DeliveryView,
  Destinations,
  FeatureView,
  FeedbackView,
  Plan,
  ReviewPreview,
  ReviewState,
  SpecsState,
  SpecsView,
  RunReport,
  RunSnapshot,
  RunSummary,
  ScenarioView,
  WorkspaceRole,
  ConnectionKind,
  type HumanVerdict,
  type ViewerRole,
} from '@air/shared';
import { z } from 'zod';
import { INTERNAL_API_SECRET, ORCHESTRATOR_URL } from '$app/env/private';

export class OrchestratorError extends Error {
  status: number;
  body: unknown = null;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T extends z.ZodType>(
  path: string,
  schema: T,
  init: RequestInit = {},
): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await fetch(new URL(`/internal${path}`, ORCHESTRATOR_URL), {
      ...init,
      headers: {
        authorization: `Bearer ${INTERNAL_API_SECRET}`,
        // Only with a body: Fastify rejects an empty body declared as JSON (body-less DELETE/POST).
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new OrchestratorError(503, 'orchestrator unreachable');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new OrchestratorError(res.status, text || res.statusText);
    try {
      err.body = JSON.parse(text) as unknown;
    } catch {
      /* not JSON */
    }
    throw err;
  }
  if (res.status === 204) return schema.parse(null);
  return schema.parse(await res.json());
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const r = (id: string) => `/runs/${encodeURIComponent(id)}`;

/** Phase 10: what a repository is tested on (web, or a native app through Appium). */
export const AppTarget = z.object({
  platform: z.enum(['web', 'android', 'ios', 'macos']),
  build: z.string().optional(),
  app: z.string().optional(),
  appId: z.string().optional(),
  device: z.string().optional(),
  reversePorts: z.array(z.number()),
  resetBetweenScenarios: z.boolean(),
});
export type AppTarget = z.infer<typeof AppTarget>;

const Check = z.object({ ok: z.boolean(), configured: z.boolean(), detail: z.string() });
export const RepoSettings = z.object({
  id: z.string(),
  fullName: z.string(),
  installed: z.boolean(),
  trusted: z.boolean(),
  workspaceId: z.string().nullable().optional(),
  setupScript: z.string().nullable(),
  secrets: z.array(z.string()),
  expectedSecrets: z.array(z.string()),
  report: z.record(z.string(), z.unknown()),
  review: z.record(z.string(), z.unknown()),
  target: AppTarget,
  server: z.object({ github: z.boolean(), slack: z.boolean(), clickup: z.boolean() }),
});
export type RepoSettings = z.infer<typeof RepoSettings>;
export const IntegrationChecks = z.object({ github: Check, slack: Check, clickup: Check });
export type IntegrationChecks = z.infer<typeof IntegrationChecks>;

const Live = z.object({ worker: z.boolean(), viewers: z.number(), hasSnapshot: z.boolean() });
export const RunListItem = RunSummary.extend({ live: Live });
export type RunListItem = z.infer<typeof RunListItem>;

export const Workspace = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  personal: z.boolean(),
  role: WorkspaceRole,
});
export type Workspace = z.infer<typeof Workspace>;
export const PublicUser = z.object({
  id: z.string(),
  login: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export const Member = z.object({
  userId: z.string(),
  login: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  role: WorkspaceRole,
  joinedAt: z.string(),
});
export type Member = z.infer<typeof Member>;
export const PendingInvite = z.object({
  id: z.string(),
  role: WorkspaceRole,
  expiresAt: z.string(),
  createdAt: z.string(),
});
export const AuditEvent = z.object({
  id: z.number(),
  actorLogin: z.string(),
  action: z.string(),
  target: z.string().nullable(),
  detail: z.unknown(),
  at: z.string(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;
export const RunPage = z.object({
  items: z.array(RunSummary.extend({ live: Live.nullable() })),
  nextCursor: z.string().nullable(),
});
export type RunPage = z.infer<typeof RunPage>;
export const RunAccess = z.object({
  legacy: z.object({ owner: z.string(), name: z.string() }).nullable(),
  workspaceId: z.string().optional(),
  workspaceRole: WorkspaceRole.nullable(),
  role: z.enum(['viewer', 'reviewer']).nullable(),
});

export const ConnectionView = z.object({
  id: z.string(),
  workspaceId: z.string(),
  repoId: z.string().nullable(),
  kind: ConnectionKind,
  label: z.string(),
  method: z.string(),
  meta: z.record(z.string(), z.unknown()),
  hint: z.string(),
  verifiedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ConnectionView = z.infer<typeof ConnectionView>;
const ConnCheck = z.object({
  ok: z.boolean(),
  detail: z.string(),
  account: z.string().optional(),
  models: z.array(z.string()).optional(),
});
export const ConnectionsPayload = z.object({
  connections: z.array(ConnectionView),
  kinds: z.array(
    z.object({
      kind: ConnectionKind,
      label: z.string(),
      group: z.enum(['ai', 'git', 'delivery']),
      secretLabel: z.string(),
      helpUrl: z.string(),
      available: z.boolean(),
      local: z.boolean().optional(),
    }),
  ),
  localCli: z.boolean().default(false),
  oauth: z.object({
    slack: z.object({ clientId: z.string(), scopes: z.string() }).nullable(),
    clickup: z.object({ clientId: z.string() }).nullable(),
    openrouter: z.object({ pkce: z.literal(true) }),
  }),
  platformFallback: z.boolean(),
  encryption: z.boolean(),
});
export type ConnectionsPayload = z.infer<typeof ConnectionsPayload>;
const ConnResult = z.object({ connection: ConnectionView, check: ConnCheck.optional() });

export const WorkspaceRepo = z.object({
  id: z.string(),
  provider: z.string(),
  owner: z.string(),
  name: z.string(),
  fullName: z.string(),
  defaultBranch: z.string().nullable(),
  private: z.boolean(),
  trusted: z.boolean(),
  installed: z.boolean(),
  access: z.enum(['app', 'token']).nullable(),
  createdAt: z.string(),
  lastRun: RunSummary.nullable(),
});
export type WorkspaceRepo = z.infer<typeof WorkspaceRepo>;
export const Candidate = z.object({
  fullName: z.string(),
  private: z.boolean(),
  description: z.string().nullable(),
  pushedAt: z.string().nullable(),
});
export type Candidate = z.infer<typeof Candidate>;
export const PullItem = z.object({
  number: z.number(),
  title: z.string(),
  author: z.string().nullable(),
  authorAvatar: z.string().nullable(),
  headRef: z.string(),
  headSha: z.string(),
  baseRef: z.string(),
  draft: z.boolean(),
  updatedAt: z.string(),
  htmlUrl: z.string(),
  lastRun: RunSummary.nullable(),
});
export type PullItem = z.infer<typeof PullItem>;
export const Preflight = z.object({
  repo: z.string(),
  prState: z.enum(['open', 'closed', 'merged']).nullable().default(null),
  branch: z.string(),
  headSha: z.string(),
  prNumber: z.number().nullable(),
  title: z.string(),
  body: z.string(),
  baseSha: z.string().nullable(),
  previewUrl: z.string().nullable(),
  previewSource: z.string().nullable(),
  /** Phase 10: web, or a native app built and driven on a device (`target` describes it). */
  platform: z.enum(['web', 'android', 'ios', 'macos']).default('web'),
  target: z
    .object({
      build: z.string().nullable(),
      app: z.string().nullable(),
      appId: z.string().nullable(),
      device: z.string().nullable(),
      problem: z.string().nullable(),
    })
    .nullable()
    .default(null),
  warnings: z.array(z.string()),
  ai: z.object({
    ready: z.boolean(),
    provider: z.string().nullable(),
    source: z.string().nullable(),
    model: z.string().nullable().default(null),
    problem: z.string().nullable().default(null),
  }),
  access: z.enum(['app', 'token']),
});
export type Preflight = z.infer<typeof Preflight>;

/** Acting-user header for tenancy-aware internal routes. */
const as = (uid: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { ...init.headers, 'x-user-id': uid },
});
const ws = (id: string) => `/workspaces/${encodeURIComponent(id)}`;

const WsRef = z.object({ id: z.string(), name: z.string() });
export const DeletionPlan = z.object({
  deletes: z.array(WsRef),
  leaves: z.array(WsRef),
  blocked: z.array(WsRef),
});

export const tenancy = {
  deletionPlan: (uid: string) => call('/me/deletion', DeletionPlan, as(uid)),
  deleteAccount: (uid: string, confirm: string) =>
    call('/me', z.object({ ok: z.boolean() }), as(uid, json('DELETE', { confirm }))),
  me: (uid: string) =>
    call(
      '/me',
      z.object({ user: PublicUser.extend({ email: z.string().nullable() }), workspaces: z.array(Workspace) }),
      as(uid),
    ),
  createWorkspace: (uid: string, name: string) =>
    call('/workspaces', Workspace, as(uid, json('POST', { name }))),
  workspace: (uid: string, id: string) => call(ws(id), Workspace.extend({ createdAt: z.string() }), as(uid)),
  renameWorkspace: (uid: string, id: string, name: string) =>
    call(ws(id), z.object({ id: z.string(), name: z.string() }), as(uid, json('PATCH', { name }))),
  deleteWorkspace: (uid: string, id: string) =>
    call(ws(id), z.object({ ok: z.boolean() }), as(uid, { method: 'DELETE' })),
  members: (uid: string, id: string) =>
    call(
      `${ws(id)}/members`,
      z.object({ members: z.array(Member), invites: z.array(PendingInvite) }),
      as(uid),
    ),
  setRole: (uid: string, id: string, userId: string, role: WorkspaceRole) =>
    call(
      `${ws(id)}/members/${encodeURIComponent(userId)}`,
      z.object({ ok: z.boolean() }),
      as(uid, json('PATCH', { role })),
    ),
  removeMember: (uid: string, id: string, userId: string) =>
    call(
      `${ws(id)}/members/${encodeURIComponent(userId)}`,
      z.object({ ok: z.boolean() }),
      as(uid, { method: 'DELETE' }),
    ),
  invite: (uid: string, id: string, role: 'admin' | 'member' | 'viewer') =>
    call(
      `${ws(id)}/invites`,
      z.object({ token: z.string(), expiresAt: z.string() }),
      as(uid, json('POST', { role })),
    ),
  revokeInvite: (uid: string, id: string, inviteId: string) =>
    call(
      `${ws(id)}/invites/${encodeURIComponent(inviteId)}`,
      z.object({ ok: z.boolean() }),
      as(uid, { method: 'DELETE' }),
    ),
  inviteInfo: (token: string) =>
    call(
      `/invites/${encodeURIComponent(token)}`,
      z.object({
        workspaceId: z.string(),
        workspaceName: z.string(),
        role: WorkspaceRole,
        expiresAt: z.string(),
      }),
    ),
  acceptInvite: (uid: string, token: string) =>
    call(
      `/invites/${encodeURIComponent(token)}/accept`,
      z.object({ workspaceId: z.string() }),
      as(uid, { method: 'POST' }),
    ),
  audit: (uid: string, id: string, before?: number) =>
    call(
      `${ws(id)}/audit${before ? `?before=${before}` : ''}`,
      z.object({ events: z.array(AuditEvent) }),
      as(uid),
    ),
  connections: (uid: string, id: string) => call(`${ws(id)}/connections`, ConnectionsPayload, as(uid)),
  saveConnection: (uid: string, id: string, body: object) =>
    call(`${ws(id)}/connections`, ConnResult, as(uid, json('PUT', body))),
  testConnection: (uid: string, id: string, cid: string) =>
    call(`${ws(id)}/connections/${encodeURIComponent(cid)}/test`, ConnResult, as(uid, { method: 'POST' })),
  patchConnection: (uid: string, id: string, cid: string, body: object) =>
    call(`${ws(id)}/connections/${encodeURIComponent(cid)}`, ConnResult, as(uid, json('PATCH', body))),
  deleteConnection: (uid: string, id: string, cid: string) =>
    call(
      `${ws(id)}/connections/${encodeURIComponent(cid)}`,
      z.object({ ok: z.boolean() }),
      as(uid, { method: 'DELETE' }),
    ),
  oauthExchange: (uid: string, provider: string, body: object) =>
    call(`/oauth/${encodeURIComponent(provider)}/exchange`, ConnResult, as(uid, json('POST', body))),
  repos: (uid: string, id: string) =>
    call(`${ws(id)}/repos`, z.object({ repos: z.array(WorkspaceRepo), githubApp: z.boolean() }), as(uid)),
  candidates: (uid: string, id: string, q: string) =>
    call(
      `${ws(id)}/git/candidates?q=${encodeURIComponent(q)}`,
      z.object({ source: z.string().nullable(), repos: z.array(Candidate) }),
      as(uid),
    ),
  addRepo: (uid: string, id: string, body: object) =>
    call(
      `${ws(id)}/repos`,
      z.object({ repo: WorkspaceRepo, created: z.boolean() }),
      as(uid, json('POST', body)),
    ),
  removeRepo: (uid: string, id: string, repoId: string) =>
    call(
      `${ws(id)}/repos/${encodeURIComponent(repoId)}`,
      z.object({ ok: z.boolean() }),
      as(uid, { method: 'DELETE' }),
    ),
  pulls: (uid: string, id: string, repoId: string) =>
    call(
      `${ws(id)}/repos/${encodeURIComponent(repoId)}/pulls`,
      z.object({
        repo: WorkspaceRepo,
        connected: z.boolean(),
        pulls: z.array(PullItem),
        branches: z.array(z.string()),
      }),
      as(uid),
    ),
  preflight: (uid: string, body: object) => call('/runs/preflight', Preflight, as(uid, json('POST', body))),
  startRun: (uid: string, body: object) =>
    call('/runs', z.object({ runId: z.string() }), as(uid, json('POST', body))),
  runAccess: (uid: string, runId: string) =>
    call(`/access/runs/${encodeURIComponent(runId)}`, RunAccess, as(uid)),
  runsPage: (uid: string, query: URLSearchParams) => call(`/runs/page?${query.toString()}`, RunPage, as(uid)),
};

export const orchestrator = {
  upsertUser: (body: {
    provider: string;
    providerAccountId: string;
    login: string;
    name?: string | null;
    avatarUrl?: string | null;
    email?: string | null;
  }) =>
    call(
      '/users/upsert',
      z.object({ user: PublicUser, created: z.boolean(), workspaces: z.array(Workspace) }),
      json('POST', body),
    ),
  listRuns: (status?: string) =>
    call(`/runs${status ? `?status=${encodeURIComponent(status)}` : ''}`, z.array(RunListItem)),
  getRun: (id: string) =>
    call(
      `/runs/${encodeURIComponent(id)}`,
      z.object({
        run: RunSummary,
        meta: z.record(z.string(), z.unknown()),
        review: z
          .object({ mode: z.string(), pauseWhileCommenting: z.boolean(), afterBriefing: z.string() })
          .partial()
          .optional(),
        error: z.string().nullable(),
        live: Live,
        snapshot: RunSnapshot.nullable(),
      }),
    ),
  getPlan: (id: string) =>
    call(
      `/runs/${encodeURIComponent(id)}/plan`,
      z.object({
        plan: Plan.nullable(),
        version: z.number(),
        source: z.enum(['ai', 'human']).optional(),
        approvedBy: z.string().nullable().optional(),
        status: z.string(),
        editable: z.boolean().optional(),
        minutes: z.record(z.string(), z.number()).optional(),
        features: z.array(FeatureView).optional(),
      }),
    ),
  putPlan: (id: string, body: { plan: unknown; approve: boolean; login: string }) =>
    call(`/runs/${encodeURIComponent(id)}/plan`, z.object({ version: z.number(), status: z.string() }), {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getReport: (id: string) => call(`/runs/${encodeURIComponent(id)}/report`, RunReport),
  setVerdict: (
    id: string,
    scenarioId: string,
    body: { verdict: HumanVerdict | null; note?: string | null; login: string },
  ) =>
    call(
      `/runs/${encodeURIComponent(id)}/scenarios/${encodeURIComponent(scenarioId)}/verdict`,
      ScenarioView,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  acceptAiPassed: (id: string, login: string) =>
    call(`/runs/${encodeURIComponent(id)}/verdicts/accept-ai-passed`, z.object({ updated: z.number() }), {
      method: 'POST',
      body: JSON.stringify({ login }),
    }),
  abort: (id: string) =>
    call(`/runs/${encodeURIComponent(id)}/abort`, z.object({ ok: z.boolean() }), { method: 'POST' }),
  // ── guided review & submission (§5.22–5.24) ──
  listFeedback: (id: string) => call(`${r(id)}/feedback`, z.array(FeedbackView)),
  createFeedback: (id: string, body: object) => call(`${r(id)}/feedback`, FeedbackView, json('POST', body)),
  patchFeedback: (id: string, fid: string, body: object) =>
    call(`${r(id)}/feedback/${encodeURIComponent(fid)}`, FeedbackView, json('PATCH', body)),
  deleteFeedback: (id: string, fid: string) =>
    call(`${r(id)}/feedback/${encodeURIComponent(fid)}`, z.null(), { method: 'DELETE' }),
  dismissDrafts: (id: string, login: string) =>
    call(`${r(id)}/feedback/dismiss-drafts`, z.object({ updated: z.number() }), json('POST', { login })),
  feedbackScreenshot: (id: string, fid: string) =>
    call(`${r(id)}/feedback/${encodeURIComponent(fid)}/screenshot`, z.object({ url: z.string() })),
  patchFeature: (id: string, fid: string, body: object) =>
    call(`${r(id)}/features/${encodeURIComponent(fid)}`, FeatureView, json('PATCH', body)),
  reviewState: (id: string) => call(`${r(id)}/review`, ReviewState),
  destinations: (id: string) => call(`${r(id)}/review/destinations`, Destinations),
  preview: (id: string, body: object) => call(`${r(id)}/review/preview`, ReviewPreview, json('POST', body)),
  submit: (id: string, body: object) => call(`${r(id)}/submit`, ReviewState, json('POST', body)),
  retryDelivery: (id: string, did: string, login: string) =>
    call(`${r(id)}/deliveries/${encodeURIComponent(did)}/retry`, DeliveryView, json('POST', { login })),
  resume: (id: string, featureId: string, login: string) =>
    call(`${r(id)}/resume`, z.object({ ok: z.boolean() }), json('POST', { featureId, login })),
  specs: (id: string) => call(`${r(id)}/specs`, SpecsView),
  generateSpecs: (id: string, login: string) =>
    call(`${r(id)}/specs`, z.object({ state: SpecsState }), json('POST', { login })),
  listRepos: () =>
    call(
      '/repos',
      z.array(
        z.object({
          id: z.string(),
          fullName: z.string(),
          installed: z.boolean(),
          trusted: z.boolean(),
          workspaceId: z.string().nullable().optional(),
        }),
      ),
    ),
  repoSettings: (repoId: string) => call(`/repos/${encodeURIComponent(repoId)}`, RepoSettings),
  setTrusted: (repoId: string, trusted: boolean, login: string) =>
    call(
      `/repos/${encodeURIComponent(repoId)}`,
      z.object({ trusted: z.boolean() }),
      json('PATCH', { trusted, login }),
    ),
  setTarget: (repoId: string, target: unknown, login: string) =>
    call(
      `/repos/${encodeURIComponent(repoId)}/target`,
      z.object({ target: AppTarget }),
      json('PUT', { target, login }),
    ),
  setSecret: (repoId: string, name: string, value: string, login: string) =>
    call(
      `/repos/${encodeURIComponent(repoId)}/secrets/${encodeURIComponent(name)}`,
      z.object({ secrets: z.array(z.string()) }),
      json('PUT', { value, login }),
    ),
  deleteSecret: (repoId: string, name: string) =>
    call(
      `/repos/${encodeURIComponent(repoId)}/secrets/${encodeURIComponent(name)}`,
      z.object({ secrets: z.array(z.string()) }),
      {
        method: 'DELETE',
      },
    ),
  testIntegrations: (repoId: string) =>
    call(`/repos/${encodeURIComponent(repoId)}/integrations/test`, IntegrationChecks, { method: 'POST' }),
  viewerToken: (runId: string, login: string, role: ViewerRole) =>
    call('/viewer-token', z.object({ token: z.string(), expiresAt: z.number() }), {
      method: 'POST',
      body: JSON.stringify({ runId, login, role }),
    }),
};
