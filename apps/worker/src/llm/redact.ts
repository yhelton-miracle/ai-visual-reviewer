import type { LlmClient, LlmRequest } from './types.ts';

/** Values shorter than this are not redacted (would mangle ordinary text such as "1" or "yes"). */
const MIN_LEN = 4;

/**
 * A JSON Web Token (or the start of one, when a UI cuts it short): base64url JSON always begins with "eyJ".
 * Apps put access tokens in URLs (an Android app opening `…/<jwt>?app=true` in Chrome shows it in the address
 * bar), so they reach snapshots without ever being a repo secret.
 */
const JWT = /eyJ[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]*){0,2}/g;

/** Replaces token-shaped strings (see JWT) with `[token]`. */
export function scrubTokens(text: string): string {
  return text.includes('eyJ') ? text.replace(JWT, '[token]') : text;
}

/** Replaces every secret value in `text` with `[secret:NAME]`, and any token-shaped string with `[token]`. */
export function redactText(text: string, secrets: Map<string, string>): string {
  let out = scrubTokens(text);
  // Longest first, so a secret that contains another is replaced whole.
  for (const [name, value] of [...secrets].sort((a, b) => b[1].length - a[1].length)) {
    if (value.length < MIN_LEN) continue;
    out = out.split(value).join(`[secret:${name}]`);
  }
  return out;
}

function deep(v: unknown, secrets: Map<string, string>): unknown {
  if (typeof v === 'string') return redactText(v, secrets);
  if (Array.isArray(v)) return v.map((x) => deep(x, secrets));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    // Image bytes are base64: never rewrite them (a match there would corrupt the image, not leak text).
    if (o.type === 'base64' && typeof o.data === 'string') return o;
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, deep(x, secrets)]));
  }
  return v;
}

/**
 * §5.25 "the LLM never sees secret values": a last line of defense at the model boundary. Tools already
 * mask password fields and never return secrets, but a secret typed into a plain text field (or echoed by the
 * app, e.g. "Signed in as demo@example.com") would otherwise reach the model through a snapshot.
 */
export function redactingClient(llm: LlmClient, secrets: Map<string, string>): LlmClient {
  return {
    create: (req, opts) => llm.create(deep(req, secrets) as LlmRequest, opts),
  };
}
