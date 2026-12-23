import { json } from '@sveltejs/kit';
import { OrchestratorError } from './orchestrator.ts';

/** Runs an orchestrator call and mirrors its status/body (e.g. 422 `issues`) back to the browser. */
export async function relay(fn: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    const out = await fn();
    return out === null ? new Response(null, { status: 204 }) : json(out, { status });
  } catch (e) {
    if (e instanceof OrchestratorError) {
      return json(e.body ?? { error: e.message }, { status: e.status >= 500 ? 502 : e.status });
    }
    throw e;
  }
}

/** Parses a JSON body; non-JSON becomes an empty object so zod on the orchestrator rejects it. */
export async function body(req: Request): Promise<Record<string, unknown>> {
  const b: unknown = await req.json().catch(() => ({}));
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}
