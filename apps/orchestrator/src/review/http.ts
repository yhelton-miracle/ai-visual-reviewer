/** Error from an integration call. `retryable` errors are retried by the deliver_submission job. */
export class IntegrationError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;
  constructor(message: string, retryable: boolean, status: number | null = null) {
    super(message);
    this.retryable = retryable;
    this.status = status;
  }
}

export interface HttpOptions {
  /** In-call retries for 429 and 5xx before giving up (the job layer retries again with backoff). */
  retries?: number;
  /** Longest Retry-After we wait inline; longer waits become a job retry. */
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Parses Retry-After (seconds or HTTP date) into ms. */
export function retryAfterMs(h: string | null, now = Date.now()): number | null {
  if (!h) return null;
  const n = Number(h);
  if (Number.isFinite(n)) return Math.max(0, n * 1000);
  const d = Date.parse(h);
  return Number.isNaN(d) ? null : Math.max(0, d - now);
}

/** fetch + JSON with 429 (honoring Retry-After) and 5xx retries. Never logs or echoes request headers. */
export async function requestJson<T>(url: string, init: RequestInit, opts: HttpOptions = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? defaultSleep;
  const maxWait = opts.maxWaitMs ?? 30_000;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (attempt < retries) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw new IntegrationError(`network error: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    if (res.status === 429 || res.status >= 500) {
      const wait =
        res.status === 429 ? (retryAfterMs(res.headers.get('retry-after')) ?? 1000) : 500 * 2 ** attempt;
      if (attempt < retries && wait <= maxWait) {
        await sleep(wait);
        continue;
      }
      throw new IntegrationError(
        `HTTP ${res.status}${res.status === 429 ? ' (rate limited)' : ''}`,
        true,
        res.status,
      );
    }
    const text = await res.text();
    if (!res.ok) {
      let detail: string;
      try {
        const j = JSON.parse(text) as { err?: unknown; message?: unknown; error?: unknown };
        const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
        // `{ error: { message } }` is the Anthropic/OpenAI/Gemini shape.
        const nested =
          j.error && typeof j.error === 'object'
            ? str((j.error as { message?: unknown }).message)
            : undefined;
        detail = str(j.err) ?? str(j.message) ?? nested ?? str(j.error) ?? '';
      } catch {
        detail = text.slice(0, 200);
      }
      throw new IntegrationError(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`, false, res.status);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}
