import {
  FeatureView,
  Plan,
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
        'content-type': 'application/json',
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
  return schema.parse(await res.json());
}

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
  viewerToken: (runId: string, login: string, role: ViewerRole) =>
    call('/viewer-token', z.object({ token: z.string(), expiresAt: z.number() }), {
      method: 'POST',
      body: JSON.stringify({ runId, login, role }),
    }),
};
