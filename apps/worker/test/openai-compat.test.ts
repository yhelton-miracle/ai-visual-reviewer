import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultConfig, Plan } from '@air/shared';
import { OpenAiCompatClient, clearOldToolResults } from '../src/llm/openai-compat.ts';
import { clientFor, makeLlmResolver, NoAiError } from '../src/llm/resolve.ts';
import { planChange } from '../src/agent/planner.ts';
import { toolDefinitions } from '../src/agent/tools.ts';
import type { LlmRequest } from '../src/llm/types.ts';

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function fakeFetch(responses: (Response | (() => Response))[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body ?? '{}')) });
    const r = responses.shift();
    if (!r) throw new Error('unexpected request');
    return typeof r === 'function' ? r() : r;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const completion = (message: Record<string, unknown>, finish = 'stop', usage?: Record<string, unknown>) => ({
  id: 'chatcmpl-1',
  model: 'gpt-test',
  choices: [{ finish_reason: finish, message }],
  usage: usage ?? { prompt_tokens: 120, completion_tokens: 30 },
});

const executorRequest = (): LlmRequest => ({
  model: 'gpt-test',
  max_tokens: 16000,
  system: [{ type: 'text', text: 'You are a QA agent.', cache_control: { type: 'ephemeral' } }],
  tools: toolDefinitions(),
  thinking: { type: 'adaptive', display: 'summarized' },
  output_config: { effort: 'high' },
  messages: [
    { role: 'user', content: 'Scenario: add a note' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'secret reasoning', signature: 'sig' },
        { type: 'text', text: 'Taking a snapshot.' },
        { type: 'tool_use', id: 'call_1', name: 'snapshot', input: {} },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call_1',
          content: [
            { type: 'text', text: '[e1] button "Save"' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
          ],
        },
        { type: 'text', text: 'Reviewer says: hurry up' },
      ],
    },
  ],
});

describe('OpenAiCompatClient — request translation', () => {
  it('maps system, tools, tool calls/results and screenshots to chat-completions', () => {
    const c = new OpenAiCompatClient({ provider: 'openai', apiKey: 'sk-x', baseUrl: 'https://api.test/v1/' });
    const body = c.toChatRequest(executorRequest());
    const msgs = body.messages as Record<string, unknown>[];

    expect(body.max_completion_tokens).toBe(8192); // clamped from 16000
    expect(body.max_tokens).toBeUndefined();
    expect(body.tool_choice).toBe('auto');
    expect((body.tools as unknown[]).length).toBe(toolDefinitions().length);
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('betas');

    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(msgs[0]!.content).toBe('You are a QA agent.');
    const asst = msgs[2] as { content: string; tool_calls: { id: string; function: { name: string } }[] };
    expect(asst.content).toBe('Taking a snapshot.'); // thinking dropped
    expect(JSON.stringify(asst)).not.toContain('secret reasoning');
    expect(asst.tool_calls[0]).toMatchObject({ id: 'call_1', function: { name: 'snapshot' } });
    expect(msgs[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '[e1] button "Save"' });
    const last = msgs[4]!.content as { type: string; image_url?: { url: string }; text?: string }[];
    expect(last.find((p) => p.type === 'image_url')?.image_url?.url).toBe('data:image/jpeg;base64,AAAA');
    expect(last.some((p) => p.text === 'Reviewer says: hurry up')).toBe(true);
  });

  it('uses max_tokens for Gemini/OpenRouter and json_schema response_format for structured output', () => {
    const c = new OpenAiCompatClient({
      provider: 'gemini',
      apiKey: 'k',
      baseUrl: 'https://g.test',
      maxOutputTokens: 30000,
    });
    const body = c.toChatRequest({
      model: 'gemini-x',
      max_tokens: 32000,
      messages: [{ role: 'user', content: 'plan' }],
      output_config: { format: { type: 'json_schema', schema: { type: 'object' } } },
    });
    expect(body.max_tokens).toBe(30000);
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'output', schema: { type: 'object' }, strict: false },
    });
  });

  it('clears old snapshots once the conversation is large, keeping the newest and verdict tools', () => {
    const big = 'x'.repeat(1000);
    const msgs = [
      { role: 'system' as const, content: 's' },
      ...[1, 2, 3, 4].flatMap((i) => [
        {
          role: 'assistant' as const,
          content: null,
          tool_calls: [
            {
              id: `c${i}`,
              type: 'function' as const,
              function: { name: i === 1 ? 'check' : 'snapshot', arguments: '{}' },
            },
          ],
        },
        { role: 'tool' as const, tool_call_id: `c${i}`, content: big },
      ]),
    ];
    const out = clearOldToolResults(msgs, 2000, 1);
    const tools = out.filter((m) => m.role === 'tool') as { tool_call_id: string; content: string }[];
    expect(tools.find((t) => t.tool_call_id === 'c1')!.content).toBe(big); // `check` is kept
    expect(tools.find((t) => t.tool_call_id === 'c2')!.content).toContain('cleared');
    expect(tools.find((t) => t.tool_call_id === 'c3')!.content).toContain('cleared');
    expect(tools.find((t) => t.tool_call_id === 'c4')!.content).toBe(big); // newest
    expect(clearOldToolResults(msgs, 1_000_000, 1)).toBe(msgs); // under the threshold: untouched
  });
});

describe('OpenAiCompatClient — responses and errors', () => {
  it('turns tool calls into tool_use blocks and reports usage with cached tokens', async () => {
    const f = fakeFetch([
      json(
        completion(
          {
            content: 'Clicking save',
            tool_calls: [{ id: 'call_9', function: { name: 'click', arguments: '{"ref":"e1"}' } }],
          },
          'tool_calls',
          { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } },
        ),
      ),
    ]);
    const c = new OpenAiCompatClient({
      provider: 'openai',
      apiKey: 'sk-x',
      baseUrl: 'https://api.test/v1',
      fetch: f.fn,
    });
    const res = await c.create(executorRequest());
    expect(f.calls[0]!.url).toBe('https://api.test/v1/chat/completions');
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer sk-x');
    expect(res.stop_reason).toBe('tool_use');
    expect(res.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'Clicking save' }),
      expect.objectContaining({ type: 'tool_use', id: 'call_9', name: 'click', input: { ref: 'e1' } }),
    ]);
    expect(res.usage).toMatchObject({ input_tokens: 600, cache_read_input_tokens: 400, output_tokens: 50 });
  });

  it('maps length → max_tokens, content_filter/refusal → refusal, and survives bad tool JSON', async () => {
    const f = fakeFetch([
      json(completion({ content: 'partial' }, 'length')),
      json(completion({ content: null, refusal: 'no' }, 'stop')),
      json(
        completion(
          { tool_calls: [{ id: 'c', function: { name: 'click', arguments: '{oops' } }] },
          'tool_calls',
        ),
      ),
    ]);
    const c = new OpenAiCompatClient({
      provider: 'openrouter',
      apiKey: 'sk-or-x',
      baseUrl: 'https://or.test',
      fetch: f.fn,
    });
    const req = executorRequest();
    expect((await c.create(req)).stop_reason).toBe('max_tokens');
    expect((await c.create(req)).stop_reason).toBe('refusal');
    const bad = await c.create(req);
    expect(bad.content[0]).toMatchObject({ type: 'tool_use', input: {} });
    expect((f.calls[0]!.init.headers as Record<string, string>)['x-title']).toBe('AI Visual Reviewer');
  });

  it('retries 429/5xx honouring retry-after, and surfaces provider error messages', async () => {
    const waits: number[] = [];
    const f = fakeFetch([
      json({ error: { message: 'slow down' } }, 429, { 'retry-after': '2' }),
      json({ error: { message: 'boom' } }, 503),
      json(completion({ content: 'ok' })),
      json([{ error: { message: 'API key not valid' } }], 400),
    ]);
    const c = new OpenAiCompatClient({
      provider: 'gemini',
      apiKey: 'k',
      baseUrl: 'https://g.test',
      fetch: f.fn,
      sleep: async (ms) => void waits.push(ms),
    });
    expect((await c.create(executorRequest())).stop_reason).toBe('end_turn');
    expect(waits).toEqual([2000, 1000]);
    await expect(c.create(executorRequest())).rejects.toThrow('gemini 400: API key not valid');
    expect(f.calls).toHaveLength(4); // 400 is not retried
  });

  it('drives the real planner end-to-end through structured output', async () => {
    const valid = Plan.parse(
      JSON.parse(readFileSync(new URL('../fixtures/demo-plan.json', import.meta.url), 'utf8')),
    );
    const f = fakeFetch([json(completion({ content: JSON.stringify(valid) }))]);
    const c = new OpenAiCompatClient({
      provider: 'openai',
      apiKey: 'sk',
      baseUrl: 'https://api.test/v1',
      fetch: f.fn,
    });
    const out = await planChange(
      c,
      {
        config: defaultConfig(),
        diff: {
          files: [{ path: 'src/routes/notes/+page.svelte', status: 'A', kind: 'ui' }],
          diff: '+<h1>Notes</h1>',
          truncatedFiles: [],
          skippedFiles: [],
          routeHints: ['/notes'],
          commitMessages: ['feat: notes'],
          approxTokens: 10,
        },
        branch: 'feat/notes',
        taskIds: [],
      },
      { model: 'gpt-test', serverFeatures: false },
    );
    expect(out.plan.scenarios.length).toBe(valid.scenarios.length);
    expect(out.tokensIn).toBe(120);
    const body = f.calls[0]!.body;
    expect(body.response_format).toMatchObject({ type: 'json_schema' });
    expect(body.max_completion_tokens).toBe(8192);
  });
});

describe('credential resolution', () => {
  it('builds Claude with server features and other providers via the compat client', () => {
    const a = clientFor('anthropic', 'sk-ant-x', {});
    expect(a).toMatchObject({
      plannerModel: 'claude-opus-5-5',
      executorModel: 'claude-sonnet-5-5',
      serverFeatures: true,
    });
    const g = clientFor('gemini', 'k', { plannerModel: 'gemini-pro', executorModel: 'gemini-flash' });
    expect(g.llm).toBeInstanceOf(OpenAiCompatClient);
    expect(g).toMatchObject({
      plannerModel: 'gemini-pro',
      executorModel: 'gemini-flash',
      serverFeatures: false,
    });
    // Only a planner model: the executor reuses it.
    expect(clientFor('openai', 'k', { plannerModel: 'gpt-x' }).executorModel).toBe('gpt-x');
    expect(() => clientFor('openrouter', 'k', {})).toThrow(NoAiError);
  });

  it('legacy repos use the platform key; workspace repos only with the fallback flag', async () => {
    const platform = {
      llm: {
        create: async () => {
          throw new Error('unused');
        },
      },
      plannerModel: 'p',
      executorModel: 'e',
      serverFeatures: true,
      provider: 'platform',
    };
    const db = { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [] }) }) }) } as never;
    const legacy = { id: 'r1', workspaceId: null } as never;
    const ws = { id: 'r2', workspaceId: 'w1' } as never;
    const key = '0'.repeat(64);
    expect(await makeLlmResolver({ db, secretsKey: key, platform, platformFallback: false })(legacy)).toBe(
      platform,
    );
    await expect(
      makeLlmResolver({ db, secretsKey: key, platform, platformFallback: false })(ws),
    ).rejects.toThrow(NoAiError);
    expect(await makeLlmResolver({ db, secretsKey: key, platform, platformFallback: true })(ws)).toBe(
      platform,
    );
  });
});
