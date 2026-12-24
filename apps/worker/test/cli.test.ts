import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { cliEnv } from '@air/shared';
import {
  CliLlmClient,
  extractJson,
  extractXmlCalls,
  renderTranscript,
  toLlmMessage,
  type CliRunner,
} from '../src/llm/cli.ts';
import { clientFor, NoAiError } from '../src/llm/resolve.ts';
import { toolDefinitions } from '../src/agent/tools.ts';
import type { LlmRequest } from '../src/llm/types.ts';

const shot = (data: string) => ({
  type: 'image' as const,
  source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data },
});

const req = (): LlmRequest => ({
  model: 'sonnet',
  max_tokens: 16000,
  system: [{ type: 'text', text: 'You are a QA agent.' }],
  tools: toolDefinitions(),
  messages: [
    { role: 'user', content: 'Scenario: add a note' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 't1', name: 'snapshot', input: {} },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'page 1' }, shot('OLD')] },
      ],
    },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't2', name: 'click', input: { ref: 'e1' } }],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'page 2' }, shot('NEW')] },
      ],
    },
  ],
});

describe('CLI transcript', () => {
  it('renders tools, tool calls/results and attaches only the newest screenshot', () => {
    const r = renderTranscript(req());
    expect(r.system).toContain('You are a QA agent.');
    expect(r.system).toContain('"name":"click"'); // tool catalogue with schemas
    expect(r.prompt).toContain('→ tool_call id=t2 name=click input={"ref":"e1"}');
    expect(r.prompt).toContain('### TOOL RESULT id=t1');
    expect(r.prompt).toContain('[earlier screenshot omitted]');
    expect(r.prompt).toContain('[image 1 attached]');
    expect(r.images).toEqual([{ mediaType: 'image/jpeg', data: 'NEW' }]);
    expect(r.prompt).toContain('"tool_calls"'); // reply contract
  });

  it('uses the JSON Schema contract for structured output', () => {
    const r = renderTranscript({
      model: 'opus',
      max_tokens: 32000,
      messages: [{ role: 'user', content: '<planner-request>' }],
      output_config: { format: { type: 'json_schema', schema: { type: 'object', required: ['summary'] } } },
    });
    expect(r.prompt).toContain('"required":["summary"]');
    expect(r.images).toEqual([]);
  });
  it('keeps the newest screenshot when the latest step had none (the model must not lose what it saw)', () => {
    const r0 = req();
    const last = r0.messages[4]!;
    last.content = [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'ok' }] }];
    const r = renderTranscript(r0);
    expect(r.images).toEqual([{ mediaType: 'image/jpeg', data: 'OLD' }]);
    expect(r.prompt).not.toContain('[earlier screenshot omitted]');
  });
});

describe('CLI reply parsing', () => {
  it('extracts JSON from fences and stray prose', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a": {"b": 2}} done')).toEqual({ a: { b: 2 } });
    expect(extractJson('no json here')).toBeUndefined();
  });

  it('maps tool_calls to tool_use blocks, and garbage to plain text (so the executor nudges)', () => {
    const ok = toLlmMessage(
      '{"text":"Clicking","tool_calls":[{"name":"click","input":{"ref":"e3"}}]}',
      req(),
      'sonnet',
    );
    expect(ok.stop_reason).toBe('tool_use');
    expect(ok.content[1]).toMatchObject({ type: 'tool_use', name: 'click', input: { ref: 'e3' } });
    expect(ok.usage.input_tokens).toBe(0); // subscription: no per-token cost
    const bad = toLlmMessage('I think I should click save.', req(), 'sonnet');
    expect(bad.stop_reason).toBe('end_turn');
    expect(bad.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'I think I should click save.' }),
    ]);
  });

  it('runs native <invoke> markup as tool calls instead of showing it (seen in a real run)', () => {
    const reply =
      'Scroll to the top to find the ticket.\n<function_calls>\n<invoke name="scroll">\n' +
      '<parameter name="direction">up</parameter>\n<parameter name="amount">1500</parameter>\n' +
      '<parameter name="reason">Scroll to top</parameter>\n</invoke>\n</function_calls>';
    expect(extractXmlCalls(reply).calls).toEqual([
      { name: 'scroll', input: { direction: 'up', amount: 1500, reason: 'Scroll to top' } },
    ]);
    const msg = toLlmMessage(reply, req(), 'sonnet');
    expect(msg.stop_reason).toBe('tool_use');
    expect(msg.content[0]).toMatchObject({ type: 'text', text: 'Scroll to the top to find the ticket.' });
    expect(msg.content[1]).toMatchObject({ type: 'tool_use', name: 'scroll', input: { amount: 1500 } });
    expect(JSON.stringify(msg.content)).not.toContain('<invoke');

    // The markup inside the JSON contract's "text" field.
    const inJson = toLlmMessage(
      JSON.stringify({
        text: 'Reloading.\n<invoke name="navigate"><parameter name="path">/</parameter></invoke>',
        tool_calls: [],
      }),
      req(),
      'sonnet',
    );
    expect(inJson.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'Reloading.' }),
      expect.objectContaining({ type: 'tool_use', name: 'navigate', input: { path: '/' } }),
    ]);
  });

  it('returns only the JSON for structured output', () => {
    const plannerReq: LlmRequest = {
      model: 'opus',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'x' }],
      output_config: { format: { type: 'json_schema', schema: { type: 'object' } } },
    };
    const msg = toLlmMessage('Here is the plan:\n{"summary":"s"}', plannerReq, 'opus');
    expect(msg.content[0]).toMatchObject({ type: 'text', text: '{"summary":"s"}' });
  });
});

describe('CliLlmClient', () => {
  it('drives `claude -p` with tools, MCP, skills and settings off, and parses the result line', async () => {
    const calls: Parameters<CliRunner>[0][] = [];
    const run: CliRunner = async (o) => {
      calls.push(o);
      return {
        code: 0,
        stderr: '',
        stdout: [
          '{"type":"system","subtype":"init"}',
          JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: '{"text":"","tool_calls":[{"name":"snapshot","input":{}}]}',
          }),
        ].join('\n'),
      };
    };
    const c = new CliLlmClient({ kind: 'claude_cli', run });
    const res = await c.create(req());
    expect(res.content[0]).toMatchObject({ type: 'tool_use', name: 'snapshot' });
    const o = calls[0]!;
    expect(o.cmd).toBe('claude');
    const flag = (f: string) => o.args[o.args.indexOf(f) + 1];
    expect(flag('--tools')).toBe('');
    expect(flag('--setting-sources')).toBe('');
    expect(flag('--mcp-config')).toBe('{"mcpServers":{}}');
    expect(flag('--model')).toBe('sonnet');
    expect(o.args).toContain('--no-session-persistence');
    expect(o.args).toContain('--strict-mcp-config');
    expect(o.args).not.toContain('--bare'); // --bare would disable the subscription login
    const line = JSON.parse(o.stdin) as {
      message: { content: { type: string; source?: { data: string } }[] };
    };
    expect(line.message.content.find((b) => b.type === 'image')?.source?.data).toBe('NEW');
  });

  it('drives `codex exec` read-only with images as files and reads the last message', async () => {
    let args: string[] = [];
    const run: CliRunner = async (o) => {
      args = o.args;
      await writeFile(o.args[o.args.indexOf('-o') + 1]!, '{"text":"ok","tool_calls":[]}');
      return { code: 0, stdout: '', stderr: '' };
    };
    const c = new CliLlmClient({ kind: 'codex_cli', run });
    const res = await c.create({ ...req(), model: '' });
    expect(res.content[0]).toMatchObject({ type: 'text', text: 'ok' });
    expect(args.slice(0, 2)).toEqual(['exec', '--ephemeral']);
    expect(args[args.indexOf('-s') + 1]).toBe('read-only');
    expect(args).toContain('--ignore-user-config');
    expect(args).not.toContain('-m'); // empty model = Codex's own default
    expect(args[args.indexOf('-i') + 1]).toMatch(/image-1\.jpeg$/);
  });

  it('turns CLI failures into a clear error', async () => {
    const run: CliRunner = async () => ({
      code: 1,
      stdout: JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: 'Not logged in',
      }),
      stderr: '',
    });
    await expect(new CliLlmClient({ kind: 'claude_cli', run }).create(req())).rejects.toThrow(
      /Not logged in/,
    );
  });
});

describe('local CLI credentials', () => {
  it('scrubs server secrets and API keys that would bypass the CLI login', () => {
    const env = cliEnv({
      PATH: '/bin',
      HOME: '/home/u',
      DATABASE_URL: 'postgres://x',
      SECRETS_ENCRYPTION_KEY: 'k',
      ANTHROPIC_API_KEY: 'sk-ant',
      OPENAI_API_KEY: 'sk',
      GH_TOKEN: 'ghp',
      SLACK_BOT_TOKEN: 'xoxb',
    });
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/u' });
    for (const k of [
      'DATABASE_URL',
      'SECRETS_ENCRYPTION_KEY',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GH_TOKEN',
      'SLACK_BOT_TOKEN',
    ])
      expect(env).not.toHaveProperty(k);
  });

  it('builds CLI clients only when the server allows local accounts', () => {
    expect(() => clientFor('claude_cli', 'local-cli-account', {})).toThrow(NoAiError);
    const c = clientFor('claude_cli', 'local-cli-account', {}, { allowLocalCli: true });
    expect(c.llm).toBeInstanceOf(CliLlmClient);
    expect(c).toMatchObject({ plannerModel: 'opus', executorModel: 'sonnet', serverFeatures: false });
    const x = clientFor(
      'codex_cli',
      'local-cli-account',
      { executorModel: 'gpt-x' },
      { allowLocalCli: true },
    );
    expect(x).toMatchObject({ plannerModel: '', executorModel: 'gpt-x' });
  });
});
