import { RunSnapshot, RunSummary, type ViewerRole } from '@air/shared';
import { z } from 'zod';
import { INTERNAL_API_SECRET, ORCHESTRATOR_URL } from '$app/env/private';

export class OrchestratorError extends Error {
  status: number;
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
  if (!res.ok) throw new OrchestratorError(res.status, (await res.text().catch(() => '')) || res.statusText);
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
  viewerToken: (runId: string, login: string, role: ViewerRole) =>
    call('/viewer-token', z.object({ token: z.string(), expiresAt: z.number() }), {
      method: 'POST',
      body: JSON.stringify({ runId, login, role }),
    }),
};
