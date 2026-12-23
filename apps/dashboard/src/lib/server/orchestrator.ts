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

const Check = z.object({ ok: z.boolean(), configured: z.boolean(), detail: z.string() });
export const RepoSettings = z.object({
  id: z.string(),
  fullName: z.string(),
  installed: z.boolean(),
  trusted: z.boolean(),
  setupScript: z.string().nullable(),
  secrets: z.array(z.string()),
  expectedSecrets: z.array(z.string()),
  report: z.record(z.string(), z.unknown()),
  review: z.record(z.string(), z.unknown()),
  server: z.object({ github: z.boolean(), slack: z.boolean(), clickup: z.boolean() }),
});
export type RepoSettings = z.infer<typeof RepoSettings>;
export const IntegrationChecks = z.object({ github: Check, slack: Check, clickup: Check });
export type IntegrationChecks = z.infer<typeof IntegrationChecks>;

const Live = z.object({ worker: z.boolean(), viewers: z.number(), hasSnapshot: z.boolean() });
export const RunListItem = RunSummary.extend({ live: Live });
export type RunListItem = z.infer<typeof RunListItem>;

export const orchestrator = {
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
        z.object({ id: z.string(), fullName: z.string(), installed: z.boolean(), trusted: z.boolean() }),
      ),
    ),
  repoSettings: (repoId: string) => call(`/repos/${encodeURIComponent(repoId)}`, RepoSettings),
  setTrusted: (repoId: string, trusted: boolean, login: string) =>
    call(
      `/repos/${encodeURIComponent(repoId)}`,
      z.object({ trusted: z.boolean() }),
      json('PATCH', { trusted, login }),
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
