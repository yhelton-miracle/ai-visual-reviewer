import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { LlmClient, LlmMessage, LlmMessageParam, LlmRequest } from './types.ts';

/**
 * Replays a JSON script of assistant turns (§5.7). Scripts are keyed by scenario id (taken from the first
 * user message, which contains `"id": "<scenario-id>"`) so one file can drive a whole plan; a `planner`
 * key answers planner requests.
 *
 * Refs change every snapshot, so tool inputs may use `{ "$ref": "button:Save note" }` (role:name,
 * name matched case-insensitively as a substring) or `{ "$ref": "textbox:Title" }`; the placeholder is
 * resolved against the most recent snapshot text in the conversation.
 */
const Block = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), name: z.string(), input: z.record(z.string(), z.unknown()) }),
]);
const Turn = z.object({ content: z.array(Block) });
export const LlmScript = z.object({
  planner: z.unknown().optional(),
  /** Planner responses in order (raw strings are sent verbatim, e.g. to test the retry path). */
  plannerTurns: z.array(z.unknown()).optional(),
  scenarios: z.record(z.string(), z.array(Turn)),
});
export type LlmScript = z.infer<typeof LlmScript>;

export class ScriptedLlmClient implements LlmClient {
  private cursors = new Map<string, number>();
  private plannerCalls = 0;
  readonly requests: LlmRequest[] = [];
  private readonly script: LlmScript;
  constructor(script: LlmScript) {
    this.script = script;
  }

  static async fromFile(path: string): Promise<ScriptedLlmClient> {
    return new ScriptedLlmClient(LlmScript.parse(JSON.parse(await readFile(path, 'utf8'))));
  }

  async create(req: LlmRequest): Promise<LlmMessage> {
    this.requests.push(req);
    const firstText = textOf(req.messages[0]);
    if (firstText.includes('<planner-request>')) {
      const turns = this.script.plannerTurns;
      const n = this.plannerCalls++;
      const out = turns ? turns[Math.min(n, turns.length - 1)] : this.script.planner;
      if (out === undefined) throw new Error('script has no planner response');
      return message(
        [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out), citations: null }],
        'end_turn',
        req.model,
      );
    }
    const key = /"id":\s*"([^"]+)"/.exec(firstText)?.[1];
    // A fresh conversation (single user message) for the same scenario = a re-run → restart its script.
    if (key && req.messages.length === 1) this.cursors.set(key, 0);
    const turns = key ? this.script.scenarios[key] : undefined;
    if (!key || !turns) {
      return message(
        [
          toolUse(
            'finish_scenario',
            { verdict: 'blocked', summary: `no script for ${key ?? '?'}`, observations: [] },
            0,
          ),
        ],
        'tool_use',
        req.model,
      );
    }
    const i = this.cursors.get(key) ?? 0;
    this.cursors.set(key, i + 1);
    const turn = turns[i];
    if (!turn) {
      return message(
        [
          toolUse(
            'finish_scenario',
            { verdict: 'blocked', summary: 'script exhausted', observations: [] },
            i,
          ),
        ],
        'tool_use',
        req.model,
      );
    }
    const snap = latestSnapshotText(req.messages);
    const content = turn.content.map((b, j) =>
      b.type === 'text'
        ? { type: 'text' as const, text: b.text, citations: null }
        : toolUse(b.name, resolveRefs(b.input, snap), i * 10 + j),
    );
    return message(content, content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn', req.model);
  }
}

function toolUse(name: string, input: Record<string, unknown>, n: number) {
  return {
    type: 'tool_use' as const,
    id: `toolu_${String(n).padStart(4, '0')}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    input,
    caller: { type: 'direct' as const },
  };
}

function message(content: unknown[], stop: 'tool_use' | 'end_turn', model: string): LlmMessage {
  return {
    id: `msg_scripted_${Math.random().toString(36).slice(2)}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 1000,
      output_tokens: 100,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  } as unknown as LlmMessage;
}

function textOf(m: LlmMessageParam | undefined): string {
  if (!m?.content) return '';
  if (typeof m.content === 'string') return m.content;
  return m.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
}

function latestSnapshotText(messages: LlmMessageParam[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!m.content) continue;
    if (typeof m.content === 'string') {
      if (m.content.includes('[e')) return m.content;
      continue;
    }
    for (let j = m.content.length - 1; j >= 0; j--) {
      const b = m.content[j]!;
      if (b.type === 'tool_result') {
        const t =
          typeof b.content === 'string'
            ? b.content
            : (b.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
        if (/\[e\d+-\d+\]/.test(t)) return t;
      }
      if (b.type === 'text' && /\[e\d+-\d+\]/.test(b.text)) return b.text;
    }
  }
  return '';
}

export function resolveRef(spec: string, snapshot: string): string {
  const [role, ...rest] = spec.split(':');
  const name = rest.join(':').toLowerCase();
  const re = /^\[(e\d+-\d+)\] (\S+) "((?:[^"\\]|\\.)*)"/gm;
  for (const m of snapshot.matchAll(re)) {
    if (m[2] === role && m[3]!.toLowerCase().includes(name)) return m[1]!;
  }
  return `unresolved(${spec})`;
}

function resolveRefs(input: Record<string, unknown>, snapshot: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] =
      v && typeof v === 'object' && '$ref' in v && typeof (v as { $ref: unknown }).$ref === 'string'
        ? resolveRef((v as { $ref: string }).$ref, snapshot)
        : v;
  }
  return out;
}
