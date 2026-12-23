// Phase 9.5: one adapter for every provider that speaks the OpenAI chat-completions dialect
// (OpenAI, Google Gemini's OpenAI endpoint, OpenRouter). The agent keeps building Anthropic-shaped requests;
// this client translates them on the way out and translates the answer back, so the planner, executor,
// redaction and the scripted test client are unchanged.
import { z } from 'zod';
import type { AiProviderKind } from '@air/shared';
import type Anthropic from '@anthropic-ai/sdk';
import type { LlmClient, LlmMessage, LlmRequest } from './types.ts';

export interface OpenAiCompatOptions {
  provider: Exclude<AiProviderKind, 'anthropic'>;
  apiKey: string;
  baseUrl: string;
  /** Output-token ceiling for this provider/model. Claude-sized requests (32k) are clamped to it. */
  maxOutputTokens?: number;
  maxRetries?: number;
  /**
   * Client-side stand-in for Anthropic's server-side context editing: once the conversation is larger than
   * this many characters, tool results older than the newest `keepToolResults` are replaced by a stub.
   */
  clearAboveChars?: number;
  keepToolResults?: number;
  fetch?: typeof fetch;
  /** Tests: no real waiting between retries. */
  sleep?: (ms: number) => Promise<void>;
}

// ---------- wire types (only the parts we use) -----------------------------------------------------------

export type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Part[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

const ChatResponse = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.string().nullable().optional(),
          refusal: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({ name: z.string(), arguments: z.string().default('{}') }),
              }),
            )
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().default(0),
      completion_tokens: z.number().default(0),
      prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullable().optional(),
    })
    .nullable()
    .optional(),
});

export class LlmHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const CLEARED = '[earlier tool output cleared to save context; take a fresh snapshot if you need it]';
/** Tools whose results stay: they are short and the agent's verdict depends on them. */
const KEEP_TOOLS = new Set(['check', 'finish_scenario', 'ask_human']);

export class OpenAiCompatClient implements LlmClient {
  private readonly o: Required<Omit<OpenAiCompatOptions, 'fetch' | 'sleep'>> & {
    fetch: typeof fetch;
    sleep: (ms: number) => Promise<void>;
  };

  constructor(opts: OpenAiCompatOptions) {
    this.o = {
      maxOutputTokens: 8192,
      maxRetries: 5,
      clearAboveChars: 160_000,
      keepToolResults: 4,
      fetch: globalThis.fetch,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      ...opts,
      baseUrl: opts.baseUrl.replace(/\/+$/, ''),
    };
  }

  /** The request body that would be sent (exported for tests and debugging). */
  toChatRequest(req: LlmRequest): Record<string, unknown> {
    const messages = clearOldToolResults(toChatMessages(req), this.o.clearAboveChars, this.o.keepToolResults);
    const maxTokens = Math.min(req.max_tokens, this.o.maxOutputTokens);
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      // OpenAI's reasoning models reject `max_tokens`; Gemini and OpenRouter accept the older name.
      ...(this.o.provider === 'openai' ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    };
    if (req.tools?.length) {
      body.tools = req.tools.flatMap((t) =>
        'input_schema' in t
          ? [
              {
                type: 'function',
                function: { name: t.name, description: t.description ?? '', parameters: t.input_schema },
              },
            ]
          : [],
      );
      body.tool_choice = 'auto';
    }
    const format = req.output_config?.format;
    if (format?.type === 'json_schema')
      body.response_format = {
        type: 'json_schema',
        // Not strict: OpenAI's strict mode demands every property be required, which our schemas don't.
        json_schema: { name: 'output', schema: format.schema, strict: false },
      };
    if (this.o.provider === 'openrouter') body.usage = { include: true };
    return body;
  }

  async create(req: LlmRequest, opts: { signal?: AbortSignal } = {}): Promise<LlmMessage> {
    const body = JSON.stringify(this.toChatRequest(req));
    for (let attempt = 0; ; attempt++) {
      const res = await this.o.fetch(`${this.o.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.o.apiKey}`,
          ...(this.o.provider === 'openrouter'
            ? { 'x-title': 'AI Visual Reviewer', 'http-referer': 'https://github.com/ai-visual-reviewer' }
            : {}),
        },
        body,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (res.ok) return fromChatResponse(ChatResponse.parse(await res.json()), req.model);
      const retryable = res.status === 408 || res.status === 409 || res.status === 429 || res.status >= 500;
      const message = await errorMessage(res);
      if (!retryable || attempt >= this.o.maxRetries)
        throw new LlmHttpError(res.status, `${this.o.provider} ${res.status}: ${message}`);
      const after = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(after) && after > 0 ? after * 1000 : Math.min(30_000, 500 * 2 ** attempt);
      await this.o.sleep(wait);
    }
  }
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text) as unknown;
    const first = Array.isArray(j) ? (j[0] as unknown) : j; // Gemini sometimes wraps errors in an array.
    const err = (first as { error?: { message?: unknown } } | null)?.error;
    if (err && typeof err.message === 'string') return err.message.slice(0, 500);
  } catch {
    // not JSON
  }
  return text.slice(0, 500) || res.statusText;
}

// ---------- request translation ------------------------------------------------------------------------

function systemText(sys: LlmRequest['system']): string {
  if (!sys) return '';
  if (typeof sys === 'string') return sys;
  return sys.map((b) => b.text).join('\n\n');
}

type AnyBlock = Anthropic.Beta.Messages.BetaContentBlockParam;

function imageUrl(b: AnyBlock): string | null {
  if (b.type !== 'image') return null;
  const src = b.source;
  if (src.type === 'base64') return `data:${src.media_type};base64,${src.data}`;
  if (src.type === 'url') return src.url;
  return null;
}

export function toChatMessages(req: LlmRequest): ChatMessage[] {
  const out: ChatMessage[] = [];
  const sys = systemText(req.system);
  if (sys) out.push({ role: 'system', content: sys });

  for (const m of req.messages) {
    if (!m.content) continue;
    if (typeof m.content === 'string') {
      out.push(
        m.role === 'user' ? { role: 'user', content: m.content } : { role: 'assistant', content: m.content },
      );
      continue;
    }
    if (m.role === 'assistant') {
      const text = m.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .filter(Boolean)
        .join('\n');
      const calls = m.content.flatMap((b) =>
        b.type === 'tool_use'
          ? [
              {
                id: b.id,
                type: 'function' as const,
                function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
              },
            ]
          : [],
      );
      // Thinking blocks are Anthropic-only and are dropped here.
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // User turn: tool results become `tool` messages (they must directly follow the assistant turn), and the
    // rest (text, images, including screenshots from tool results, which `tool` messages can't carry) one user
    // message after them.
    const parts: Part[] = [];
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const blocks = typeof b.content === 'string' ? [] : (b.content ?? []);
        const text =
          typeof b.content === 'string'
            ? b.content
            : blocks.flatMap((x) => (x.type === 'text' ? [x.text] : [])).join('\n');
        out.push({
          role: 'tool',
          tool_call_id: b.tool_use_id,
          content: (b.is_error ? 'ERROR: ' : '') + (text || '(no output)'),
        });
        for (const x of blocks) {
          const url = imageUrl(x as AnyBlock);
          if (url) {
            parts.push({ type: 'text', text: `Screenshot from tool call ${b.tool_use_id}:` });
            parts.push({ type: 'image_url', image_url: { url } });
          }
        }
      } else if (b.type === 'text') {
        parts.push({ type: 'text', text: b.text });
      } else {
        const url = imageUrl(b);
        if (url) parts.push({ type: 'image_url', image_url: { url } });
      }
    }
    if (parts.length) out.push({ role: 'user', content: parts });
  }
  return out;
}

function size(m: ChatMessage): number {
  if (typeof m.content === 'string') return m.content.length;
  if (!m.content) return 0;
  return m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 1500), 0);
}

/** Replaces old tool output (snapshots) with a stub once the conversation is large, newest results kept. */
export function clearOldToolResults(msgs: ChatMessage[], aboveChars: number, keep: number): ChatMessage[] {
  if (msgs.reduce((n, m) => n + size(m), 0) <= aboveChars) return msgs;
  const names = new Map<string, string>();
  for (const m of msgs)
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name);
  const toolIdx = msgs.flatMap((m, i) =>
    m.role === 'tool' && !KEEP_TOOLS.has(names.get(m.tool_call_id) ?? '') ? [i] : [],
  );
  const clear = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - keep)));
  // Screenshots older than the newest `keep` user image turns go too (they are the largest parts).
  const imageIdx = msgs.flatMap((m, i) =>
    m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url') ? [i] : [],
  );
  const clearImages = new Set(imageIdx.slice(0, Math.max(0, imageIdx.length - keep)));
  return msgs.map((m, i) => {
    if (clear.has(i) && m.role === 'tool') return { ...m, content: CLEARED };
    if (clearImages.has(i) && m.role === 'user' && Array.isArray(m.content))
      return {
        ...m,
        content: m.content.map((p) =>
          p.type === 'image_url' ? { type: 'text' as const, text: '[image cleared]' } : p,
        ),
      };
    return m;
  });
}

// ---------- response translation -----------------------------------------------------------------------

function stopReason(finish: string | null | undefined, hasTools: boolean, refused: boolean): string {
  if (refused || finish === 'content_filter') return 'refusal';
  if (finish === 'length') return 'max_tokens';
  if (hasTools || finish === 'tool_calls' || finish === 'function_call') return 'tool_use';
  return 'end_turn';
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    // The tool's zod validation reports the missing fields back to the model, which then retries.
    return {};
  }
}

function fromChatResponse(r: z.infer<typeof ChatResponse>, model: string): LlmMessage {
  const choice = r.choices[0]!;
  const msg = choice.message;
  const content: unknown[] = [];
  if (msg.content?.trim()) content.push({ type: 'text', text: msg.content, citations: null });
  for (const c of msg.tool_calls ?? [])
    content.push({
      type: 'tool_use',
      id: c.id,
      name: c.function.name,
      input: parseArgs(c.function.arguments),
      caller: { type: 'direct' },
    });
  const cached = r.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const prompt = r.usage?.prompt_tokens ?? 0;
  return {
    id: r.id ?? `msg_compat_${Math.random().toString(36).slice(2)}`,
    type: 'message',
    role: 'assistant',
    model: r.model ?? model,
    content,
    stop_reason: stopReason(choice.finish_reason, Boolean(msg.tool_calls?.length), Boolean(msg.refusal)),
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(0, prompt - cached),
      output_tokens: r.usage?.completion_tokens ?? 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: cached,
    },
  } as unknown as LlmMessage;
}
