// Phase 9.8: the user's own subscription as the model, through a CLI signed in on this machine
// (Claude Code `claude -p`, Codex `codex exec`). Each call is one stateless CLI invocation: the conversation
// is rendered as a transcript, the CLI's own tools are off, and the answer comes back as JSON that is turned
// into Anthropic-shaped blocks, so the planner and executor are unchanged.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliEnv } from '@air/shared';
import type { LlmClient, LlmMessage, LlmRequest } from './types.ts';
import { clearOldToolResults, toChatMessages, type ChatMessage } from './openai-compat.ts';

export type CliKind = 'claude_cli' | 'codex_cli';

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type CliRunner = (o: {
  cmd: string;
  args: string[];
  stdin: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<CliResult>;

/** Spawns the CLI with a scrubbed environment (no server secrets, no API keys that would bypass the login). */
export const spawnCli: CliRunner = (o) =>
  new Promise((resolve, reject) => {
    const child = spawn(o.cmd, o.args, {
      cwd: o.cwd,
      env: cliEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => (stdout += b.toString('utf8')));
    child.stderr.on('data', (b: Buffer) => {
      if (stderr.length < 20_000) stderr += b.toString('utf8');
    });
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(kill, o.timeoutMs);
    o.signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', kill);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(o.stdin);
  });

// ---------- transcript -----------------------------------------------------------------------------------

interface Rendered {
  system: string;
  prompt: string;
  /** Screenshots attached to the newest turn only (older ones are described as omitted). */
  images: { mediaType: string; data: string }[];
}

const ONLY_JSON = 'Reply with ONLY one JSON object. No prose before or after it, no code fences.';

function dataUrl(url: string): { mediaType: string; data: string } | null {
  const m = /^data:([^;]+);base64,(.+)$/.exec(url);
  return m ? { mediaType: m[1]!, data: m[2]! } : null;
}

/** Renders an Anthropic-shaped request as a single prompt for a stateless CLI call. Exported for tests. */
export function renderTranscript(req: LlmRequest): Rendered {
  const chat = clearOldToolResults(toChatMessages(req), 120_000, 4);
  const system = chat.filter((m) => m.role === 'system').map((m) => m.content as string);
  const turns = chat.filter((m): m is Exclude<ChatMessage, { role: 'system' }> => m.role !== 'system');
  const lastAssistant = turns.map((m) => m.role).lastIndexOf('assistant');
  // The newest screenshot is always attached, even from an earlier step: otherwise the model loses what it
  // just looked at one step later and starts doubting it (seen in a real run).
  const lastImageTurn = turns.findLastIndex(
    (m) => m.role === 'user' && typeof m.content !== 'string' && m.content.some((p) => p.type !== 'text'),
  );
  const images: Rendered['images'] = [];
  const lines: string[] = [];
  turns.forEach((m, i) => {
    if (m.role === 'assistant') {
      lines.push('### ASSISTANT');
      if (m.content) lines.push(m.content);
      for (const c of m.tool_calls ?? [])
        lines.push(`→ tool_call id=${c.id} name=${c.function.name} input=${c.function.arguments}`);
    } else if (m.role === 'tool') {
      lines.push(`### TOOL RESULT id=${m.tool_call_id}`, m.content);
    } else {
      lines.push('### USER');
      if (typeof m.content === 'string') lines.push(m.content);
      else
        for (const p of m.content) {
          if (p.type === 'text') lines.push(p.text);
          else if (i > lastAssistant || i === lastImageTurn) {
            const img = dataUrl(p.image_url.url);
            if (img) {
              images.push(img);
              lines.push(`[image ${images.length} attached]`);
            }
          } else lines.push('[earlier screenshot omitted]');
        }
    }
  });

  const tools = (req.tools ?? []).flatMap((t) =>
    'input_schema' in t
      ? [{ name: t.name, description: t.description ?? '', input_schema: t.input_schema }]
      : [],
  );
  const format = req.output_config?.format;
  let contract = '';
  if (tools.length) {
    system.push(
      [
        'You act only through the tools below. You cannot run commands or read files yourself.',
        'TOOLS (JSON Schema of each input):',
        JSON.stringify(tools),
      ].join('\n'),
    );
    contract = [
      ONLY_JSON,
      'Shape: {"text": "<short note for the human, may be empty>", "tool_calls": [{"name": "<tool name>", "input": { ... }}]}',
      'Call one tool at a time unless the calls are independent. Use "tool_calls": [] only when you have nothing to do.',
    ].join('\n');
  } else if (format?.type === 'json_schema') {
    contract = `${ONLY_JSON}\nIt must match this JSON Schema:\n${JSON.stringify(format.schema)}`;
  }
  const prompt = [
    'The conversation so far (you are ASSISTANT; write the next ASSISTANT turn):',
    '',
    ...lines,
    '',
    ...(contract ? ['### INSTRUCTIONS FOR YOUR REPLY', contract] : []),
  ].join('\n');
  return { system: system.join('\n\n'), prompt, images };
}

// ---------- reply parsing --------------------------------------------------------------------------------

/** The first JSON object in a reply (tolerates code fences and stray prose). Exported for tests. */
export function extractJson(text: string): unknown {
  const t = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

/**
 * Claude sometimes answers in its native tool-call markup (`<invoke name="x"><parameter name="k">v</parameter>
 * </invoke>`) instead of the JSON contract. Turn those into calls (values parsed as JSON when they are JSON)
 * and keep only the prose, so the markup never reaches the human. Exported for tests.
 */
export function extractXmlCalls(text: string): {
  prose: string;
  calls: { name: string; input: Record<string, unknown> }[];
} {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const invokeRe = /<invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/invoke>/g;
  const paramRe = /<parameter\s+name="([^"]+)"\s*>([\s\S]*?)<\/parameter>/g;
  for (const inv of text.matchAll(invokeRe)) {
    const input: Record<string, unknown> = {};
    for (const p of (inv[2] ?? '').matchAll(paramRe)) {
      const raw = (p[2] ?? '').trim();
      let value: unknown = raw;
      try {
        value = JSON.parse(raw);
      } catch {
        /* plain string */
      }
      input[p[1] ?? ''] = value;
    }
    calls.push({ name: inv[1] ?? '', input });
  }
  if (!calls.length) return { prose: text, calls };
  const first = text.search(/<(?:[\w-]+:)?(?:function_calls|invoke)\b/);
  const prose = (first >= 0 ? text.slice(0, first) : text).trim();
  return { prose, calls };
}

function message(content: unknown[], stop: string, model: string): LlmMessage {
  return {
    id: `msg_cli_${Math.random().toString(36).slice(2)}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    // Subscription usage: no per-token price. Steps and time limits still apply; the USD limit does not.
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } as unknown as LlmMessage;
}

/** Turns the CLI's reply into Anthropic-shaped blocks. Exported for tests. */
export function toLlmMessage(reply: string, req: LlmRequest, model: string): LlmMessage {
  const hasTools = Boolean(req.tools?.length);
  if (!hasTools) {
    // Structured output: hand back just the JSON (the planner validates it and retries with the errors).
    const json = req.output_config?.format ? extractJson(reply) : undefined;
    const text = json !== undefined ? JSON.stringify(json) : reply.trim();
    return message([{ type: 'text', text, citations: null }], 'end_turn', model);
  }
  // Native tool-call markup instead of the JSON contract: prose + <invoke> blocks.
  const xml = extractXmlCalls(reply);
  const parsed = (xml.calls.length ? { text: xml.prose, tool_calls: xml.calls } : extractJson(reply)) as
    { text?: unknown; tool_calls?: unknown } | undefined;
  // …or the markup inside the JSON's "text": run those calls too and keep only the prose.
  if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
    const inner = extractXmlCalls(parsed.text);
    if (inner.calls.length) {
      parsed.text = inner.prose;
      parsed.tool_calls = [...(Array.isArray(parsed.tool_calls) ? parsed.tool_calls : []), ...inner.calls];
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    // Not JSON: surface the text; the executor nudges the model to continue with a tool call.
    return message(
      [{ type: 'text', text: reply.trim() || '(empty reply)', citations: null }],
      'end_turn',
      model,
    );
  }
  const content: unknown[] = [];
  if (typeof parsed.text === 'string' && parsed.text.trim())
    content.push({ type: 'text', text: parsed.text, citations: null });
  const calls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : [];
  for (const c of calls) {
    const call = c as { name?: unknown; input?: unknown };
    if (typeof call.name !== 'string') continue;
    content.push({
      type: 'tool_use',
      id: `toolu_cli_${Math.random().toString(36).slice(2, 12)}`,
      name: call.name,
      input: call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? call.input : {},
      caller: { type: 'direct' },
    });
  }
  if (!content.length) content.push({ type: 'text', text: '(no action)', citations: null });
  return message(
    content,
    content.some((b) => (b as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn',
    model,
  );
}

// ---------- the client -----------------------------------------------------------------------------------

export class CliError extends Error {}

export class CliLlmClient implements LlmClient {
  private readonly kind: CliKind;
  private readonly run: CliRunner;
  private readonly timeoutMs: number;
  constructor(opts: { kind: CliKind; run?: CliRunner; timeoutMs?: number }) {
    this.kind = opts.kind;
    this.run = opts.run ?? spawnCli;
    this.timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  }

  async create(req: LlmRequest, opts: { signal?: AbortSignal } = {}): Promise<LlmMessage> {
    const r = renderTranscript(req);
    // An empty working directory: no project instructions (CLAUDE.md / AGENTS.md) or files leak in.
    const dir = await mkdtemp(join(tmpdir(), 'air-cli-'));
    try {
      const reply =
        this.kind === 'claude_cli'
          ? await this.claude(r, req, dir, opts.signal)
          : await this.codex(r, req, dir, opts.signal);
      return toLlmMessage(reply, req, req.model || this.kind);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Args for `claude -p` (exported shape for tests via `claudeArgs`). */
  private async claude(r: Rendered, req: LlmRequest, cwd: string, signal?: AbortSignal): Promise<string> {
    const line = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: r.prompt },
          ...r.images.map((i) => ({
            type: 'image',
            source: { type: 'base64', media_type: i.mediaType, data: i.data },
          })),
        ],
      },
    });
    const res = await this.run({
      cmd: 'claude',
      args: claudeArgs(r.system, req.model),
      stdin: line + '\n',
      cwd,
      timeoutMs: this.timeoutMs,
      ...(signal ? { signal } : {}),
    });
    type ResultLine = { type?: string; is_error?: boolean; result?: string; subtype?: string };
    let result: ResultLine | null = null;
    for (const l of res.stdout.split('\n')) {
      if (!l.startsWith('{')) continue;
      try {
        const o = JSON.parse(l) as ResultLine;
        if (o.type === 'result') result = o;
      } catch {
        // partial line
      }
    }
    if (!result || result.is_error || res.code !== 0)
      throw new CliError(
        `Claude Code failed (${result?.subtype ?? `exit ${res.code}`}): ${(result?.result ?? res.stderr).trim().slice(0, 500) || 'no output'}`,
      );
    return result.result ?? '';
  }

  private async codex(r: Rendered, req: LlmRequest, cwd: string, signal?: AbortSignal): Promise<string> {
    const files: string[] = [];
    for (const [i, img] of r.images.entries()) {
      const f = join(cwd, `image-${i + 1}.${img.mediaType.split('/')[1] ?? 'png'}`);
      await writeFile(f, Buffer.from(img.data, 'base64'));
      files.push(f);
    }
    const out = join(cwd, 'last-message.txt');
    const res = await this.run({
      cmd: 'codex',
      args: codexArgs(cwd, out, req.model, files),
      stdin: `${r.system}\n\nDo not run shell commands or edit files; answer from the conversation only.\n\n${r.prompt}`,
      cwd,
      timeoutMs: this.timeoutMs,
      ...(signal ? { signal } : {}),
    });
    const reply = await readFile(out, 'utf8').catch(() => '');
    if (res.code !== 0 || !reply.trim())
      throw new CliError(`Codex failed (exit ${res.code}): ${res.stderr.trim().slice(-500) || 'no output'}`);
    return reply;
  }
}

/** `claude -p` with its tools, MCP servers, skills and user settings off (keeps each call ~1k tokens of overhead). */
export function claudeArgs(system: string, model: string): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    '',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    '',
    '--system-prompt',
    system || 'You are a helpful assistant.',
    ...(model ? ['--model', model] : []),
  ];
}

/** `codex exec`, ephemeral, read-only sandbox in an empty directory, user config and rules ignored. */
export function codexArgs(cwd: string, outFile: string, model: string, images: string[]): string[] {
  return [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '-s',
    'read-only',
    '-C',
    cwd,
    '--color',
    'never',
    '-o',
    outFile,
    ...(model ? ['-m', model] : []),
    ...images.flatMap((f) => ['-i', f]),
    '-',
  ];
}
