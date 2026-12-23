import picomatch from 'picomatch';

/** Glob match an origin like "https://pr-1.vercel.app" against patterns like "https://*.vercel.app". */
export function originAllowed(origin: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => picomatch.isMatch(origin, p, { nocase: true, dot: true }));
}

export function globMatch(value: string, pattern: string): boolean {
  return picomatch.isMatch(value, pattern, { dot: true });
}

export function pathIncluded(path: string, include: readonly string[], exclude: readonly string[]): boolean {
  const inc = include.length === 0 || include.some((p) => picomatch.isMatch(path, p, { dot: true }));
  return inc && !exclude.some((p) => picomatch.isMatch(path, p, { dot: true }));
}

/** Extract ClickUp task ids from free text using configured regexes (group 1 = id). */
export function extractTaskIds(
  texts: readonly (string | null | undefined)[],
  patterns: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const p of patterns) {
      const re = new RegExp(p, 'g');
      for (const m of text.matchAll(re)) if (m[1]) out.add(m[1]);
    }
  }
  return [...out];
}

/** True when an id looks like a ClickUp custom task id (e.g. "ENG-123") rather than a native id. */
export function isCustomTaskId(id: string): boolean {
  return /^[A-Z]{2,10}-\d+$/.test(id);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** Model price table (USD per million tokens). Unknown models fall back to the most expensive entry. */
export const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};

export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const p = MODEL_PRICES[model] ?? { input: 8, output: 40 };
  return (tokensIn * p.input + tokensOut * p.output) / 1_000_000;
}

export function assertNever(x: never): never {
  throw new Error(`unexpected: ${JSON.stringify(x)}`);
}

/**
 * True when a preview URL must not be tested: it matches the comma-separated host/origin globs in
 * PRODUCTION_URL_DENYLIST (e.g. "example.com,*.example.com,https://app.acme.io"), or is not http(s).
 */
export function previewUrlDenied(url: string, denylist: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  return denylist
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((p) => (p.includes('://') ? globMatch(u.origin, p) : globMatch(u.hostname, p)));
}

/** `owner/name`, `https://github.com/owner/name(.git)(/pull/12)`, `git@github.com:owner/name.git`. */
export function parseRepoRef(input: string): { owner: string; name: string; pr: number | null } | null {
  const s = input.trim();
  const m =
    /^(?:https?:\/\/[^/]+\/|git@[^:]+:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/pull\/(\d+))?\/?(?:[?#].*)?$/.exec(
      s,
    );
  if (!m?.[1] || !m[2]) return null;
  return { owner: m[1], name: m[2], pr: m[3] ? Number(m[3]) : null };
}
