import { randomUUID } from 'node:crypto';
import { settle } from '../browser/settle.ts';
import { z } from 'zod';
import { originAllowed, Risk as RiskEnum, type CheckResult, type Risk } from '@air/shared';
import type { ScenarioPage } from '../browser/session.ts';
import { stableLocator } from '../browser/locator.ts';
import { clearHighlight, highlight } from '../browser/overlay.ts';
import { StaleRefError, type RefElement } from '../browser/snapshot.ts';
import type { RunController } from '../run/controller.ts';
import type { LlmTool } from '../llm/types.ts';

const reason = z.string().min(1).max(300).describe('Short, concrete reason shown live to the human reviewer');
const risk = RiskEnum.optional().describe(
  '"high" for destructive or external-effect actions (delete, pay, send, invite)',
);
const ref = z.string().describe('Element ref from the MOST RECENT snapshot, e.g. "e3-2"');

export const ToolInputs = {
  snapshot: z.object({
    screenshot: z.boolean().optional().describe('Attach a screenshot for visual checks'),
  }),
  navigate: z.object({
    path: z.string().min(1).describe('Path relative to the preview URL, e.g. "/notes/new"'),
    reason,
    risk,
  }),
  click: z.object({ ref, reason, risk }),
  fill: z.object({ ref, value: z.string().max(5000), reason, risk }),
  fill_secret: z.object({
    ref,
    secret: z.string().describe('Secret NAME from the scenario context, never a value'),
    reason,
  }),
  select_option: z.object({ ref, value: z.string(), reason, risk }),
  press_key: z.object({ key: z.string().max(40).describe('e.g. "Enter", "Escape", "Tab"'), reason, risk }),
  hover: z.object({ ref, reason }),
  scroll: z.object({
    direction: z.enum(['up', 'down']),
    amount: z.number().int().min(50).max(5000).default(600),
    reason,
  }),
  wait_for: z.object({
    text: z.string().optional(),
    timeoutMs: z.number().int().min(100).max(10_000).default(5000),
    reason,
  }),
  check: z.object({
    kind: z.enum(['text_visible', 'element_visible', 'element_value', 'url_matches', 'element_count']),
    ref: z.string().optional().describe('Required for element_visible and element_value'),
    role: z.string().optional().describe('element_count: ARIA role to count, e.g. "listitem"'),
    name: z.string().optional().describe('element_count: optional accessible name filter'),
    expected: z.string().describe('Expected text / value / URL regex / count'),
    reason,
  }),
  ask_human: z.object({ question: z.string().min(1).max(1000) }),
  finish_scenario: z.object({
    verdict: z.enum(['pass', 'fail', 'blocked']),
    summary: z.string().min(1).max(2000),
    observations: z.array(z.string()).default([]),
  }),
} as const;

export type ToolName = keyof typeof ToolInputs;

const DESCRIPTIONS: Record<ToolName, string> = {
  snapshot:
    'List interactive elements on the current page with refs. Mutating tools return a fresh snapshot automatically.',
  navigate: 'Navigate to a path on the preview app.',
  click: 'Click an element by ref.',
  fill: 'Clear a field and type a value.',
  fill_secret:
    'Fill a field with a configured secret by NAME. The value is injected by the system and never shown to you.',
  select_option: 'Select an option in a <select> by value or label.',
  press_key: 'Press a keyboard key on the focused element.',
  hover: 'Hover an element.',
  scroll: 'Scroll the page.',
  wait_for: 'Wait until text appears (or just wait) up to timeoutMs.',
  check:
    'Deterministic assertion. Use one for every expected result. Kinds: text_visible(expected text), element_visible(ref), element_value(ref, expected value), url_matches(expected regex), element_count(role, name?, expected number).',
  ask_human: 'Ask the human reviewer a question (ambiguity, visual judgement). Blocks until answered.',
  finish_scenario:
    'End the scenario with an honest verdict: pass, fail (an expected result is not met) or blocked (could not reach the state).',
};

export const MUTATING: ReadonlySet<ToolName> = new Set([
  'navigate',
  'click',
  'fill',
  'fill_secret',
  'select_option',
  'press_key',
  'hover',
  'scroll',
]);

export function toolDefinitions(): LlmTool[] {
  return (Object.keys(ToolInputs) as ToolName[]).map((name) => {
    const schema = z.toJSONSchema(ToolInputs[name], { io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    return { name, description: DESCRIPTIONS[name], input_schema: schema as LlmTool['input_schema'] };
  });
}

// ------------------------------------------------------------------------------------------------

export interface ToolContext {
  ctl: RunController;
  sp: ScenarioPage;
  scenarioId: string;
  previewUrl: string;
  allowedOrigins: string[];
  secrets: Map<string, string>;
  usedSecrets: Set<string>;
  riskyKeywords: string[];
  nextSeq: () => number;
  checks: CheckResult[];
  askHumanTimeoutMs: number;
  /** Key of the most recent after-action screenshot (evidence for AI suggestions). */
  lastShotKey: string | null;
}

export type ToolOutcome =
  | { kind: 'result'; text: string; image?: Buffer; isError?: boolean }
  | { kind: 'finish'; verdict: 'pass' | 'fail' | 'blocked'; summary: string; observations: string[] }
  | { kind: 'stop'; reason: 'aborted' | 'skipped' | 'blocked'; message: string };

export function requiresApproval(
  tool: string,
  args: Record<string, unknown>,
  targetLabel: string | null,
  riskLevel: Risk,
  riskyKeywords: string[],
  usedSecrets: Set<string>,
): boolean {
  if (riskLevel === 'high') return true;
  if (tool === 'fill_secret' && typeof args.secret === 'string' && !usedSecrets.has(args.secret)) return true;
  const hay = [
    targetLabel ?? '',
    ...Object.entries(args)
      .filter(([k]) => k !== 'reason' && k !== 'secret')
      .map(([, v]) => (typeof v === 'string' ? v : '')),
  ]
    .join(' ')
    .toLowerCase();
  return riskyKeywords.some(
    (k) => k && new RegExp(`\\b${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay),
  );
}

function verb(tool: string): string {
  return (
    (
      {
        navigate: 'Go to',
        click: 'Click',
        fill: 'Type into',
        fill_secret: 'Fill secret',
        select_option: 'Select',
        press_key: 'Press',
        hover: 'Hover',
        scroll: 'Scroll',
      } as Record<string, string>
    )[tool] ?? tool
  );
}

async function shot(sp: ScenarioPage): Promise<Buffer | null> {
  try {
    return await sp.page.screenshot({ type: 'jpeg', quality: 70, timeout: 5000 });
  } catch {
    return null;
  }
}

async function freshSnapshot(sp: ScenarioPage): Promise<string> {
  try {
    await settle(sp.page, 1500);
    return (await sp.refs.snapshot(sp.page)).text;
  } catch (e) {
    return `(snapshot failed: ${(e as Error).message})`;
  }
}

function resolveUrl(path: string, previewUrl: string): URL {
  return /^https?:\/\//i.test(path) ? new URL(path) : new URL(path, previewUrl);
}

/** Executes one tool call. Mutating tools pass through the gate (§5.5) and are recorded as actions. */
export async function executeTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
  if (!(name in ToolInputs)) return { kind: 'result', text: `Unknown tool "${name}"`, isError: true };
  const tool = name as ToolName;
  const parsed = ToolInputs[tool].safeParse(rawInput);
  if (!parsed.success) {
    return {
      kind: 'result',
      text: `Invalid input for ${tool}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      isError: true,
    };
  }
  const input = parsed.data as Record<string, unknown>;
  const { sp } = ctx;

  if (!MUTATING.has(tool)) return executeReadTool(ctx, tool, input);

  // ---- mutating: resolve target, gate, act, record ----
  let el: RefElement | null = null;
  if (typeof input.ref === 'string') {
    try {
      el = sp.refs.element(input.ref);
    } catch (e) {
      return { kind: 'result', text: (e as Error).message, isError: true };
    }
  }
  if (tool === 'fill_secret' && !ctx.secrets.has(String(input.secret))) {
    return {
      kind: 'result',
      text: `Unknown secret "${String(input.secret)}". Available: ${[...ctx.secrets.keys()].join(', ') || 'none'}`,
      isError: true,
    };
  }
  if (tool === 'navigate') {
    const url = resolveUrl(String(input.path), ctx.previewUrl);
    if (!originAllowed(url.origin, [new URL(ctx.previewUrl).origin, ...ctx.allowedOrigins]))
      return { kind: 'result', text: 'navigation blocked: origin not allowed', isError: true };
  }

  const riskLevel = (input.risk as Risk | undefined) ?? 'low';
  const targetLabel = el
    ? `${el.role} "${el.name}"`
    : tool === 'navigate'
      ? String(input.path)
      : tool === 'press_key'
        ? String(input.key)
        : tool === 'scroll'
          ? String(input.direction)
          : null;
  const approval = requiresApproval(tool, input, targetLabel, riskLevel, ctx.riskyKeywords, ctx.usedSecrets);
  const displayArgs = tool === 'fill_secret' ? { ...input, value: '••••' } : input;
  const seq = ctx.nextSeq();
  const actionReason = String(input.reason ?? '');
  const actionId = await ctx.ctl.recorder.insertAction({
    scenarioId: ctx.scenarioId,
    seq,
    tool,
    args: displayArgs,
    reason: actionReason,
    risk: approval && riskLevel === 'low' ? 'medium' : riskLevel,
    targetLabel,
    requiresApproval: approval,
  });
  const pending = {
    id: actionId,
    scenarioId: ctx.scenarioId,
    seq,
    tool,
    args: displayArgs,
    reason: actionReason,
    risk: riskLevel,
    targetLabel,
    requiresApproval: approval,
  };
  ctx.ctl.pendingAction = pending;
  ctx.ctl.emit({ type: 'action.pending', action: pending });
  const label = `${verb(tool)}${el?.name ? `: ${el.name.slice(0, 40)}` : targetLabel && !el ? `: ${targetLabel.slice(0, 40)}` : ''}`;
  await highlight(sp.page, el?.ref ?? null, label, approval);

  const decision = await ctx.ctl.gate.beforeAction({ id: actionId, requiresApproval: approval });
  ctx.ctl.pendingAction = null;

  if (!decision.proceed) {
    await clearHighlight(sp.page);
    ctx.ctl.gate.afterAction(actionId);
    await ctx.ctl.recorder.updateAction(actionId, {
      decision: decision.kind === 'rejected' ? 'rejected' : 'auto',
      rejectReason: decision.reason,
      ok: false,
      error: decision.kind,
      finishedAt: new Date(),
    });
    ctx.ctl.emit({
      type: 'action.completed',
      actionId,
      ok: false,
      error: decision.kind === 'rejected' ? `rejected: ${decision.reason}` : decision.kind,
    });
    if (decision.kind === 'aborted') return { kind: 'stop', reason: 'aborted', message: 'run aborted' };
    if (decision.kind === 'skipped')
      return { kind: 'stop', reason: 'skipped', message: 'scenario skipped by reviewer' };
    if (decision.reason.startsWith('A human interacted')) {
      return {
        kind: 'result',
        text: `${decision.reason}\n\nFresh snapshot:\n${await freshSnapshot(sp)}`,
        isError: true,
      };
    }
    return {
      kind: 'result',
      text: `Human rejected this action: ${decision.reason}. Choose a different approach or call ask_human.`,
      isError: true,
    };
  }

  ctx.ctl.emit({ type: 'action.started', actionId });
  const startedAt = new Date();
  const before = await shot(sp);
  const locator = el ? await stableLocator(sp.page, el).catch(() => null) : tool === 'navigate' ? null : null;
  await clearHighlight(sp.page);
  sp.blockedNavigation = null;
  const urlBefore = sp.page.url();

  let ok = true;
  let error: string | null = null;
  try {
    const loc = el ? sp.refs.locator(sp.page, el.ref) : null;
    const t = { timeout: 8000 };
    switch (tool) {
      case 'navigate':
        await sp.page.goto(resolveUrl(String(input.path), ctx.previewUrl).toString(), {
          timeout: 20_000,
          waitUntil: 'domcontentloaded',
        });
        break;
      case 'click':
        await loc!.click(t);
        break;
      case 'fill':
        await loc!.fill(String(input.value), t);
        break;
      case 'fill_secret':
        await loc!.fill(ctx.secrets.get(String(input.secret))!, t);
        ctx.usedSecrets.add(String(input.secret));
        break;
      case 'select_option':
        await loc!
          .selectOption(String(input.value), t)
          .catch(async () => loc!.selectOption({ label: String(input.value) }, t));
        break;
      case 'press_key':
        await sp.page.keyboard.press(String(input.key));
        break;
      case 'hover':
        await loc!.hover(t);
        break;
      case 'scroll':
        await sp.page.mouse.wheel(0, (input.direction === 'down' ? 1 : -1) * Number(input.amount));
        break;
    }
    await settle(sp.page, tool === 'navigate' ? 5000 : 2500);
  } catch (e) {
    ok = false;
    error = e instanceof StaleRefError ? e.message : (e as Error).message.split('\n')[0]!.slice(0, 500);
  }
  if (sp.blockedNavigation) {
    ok = false;
    error = 'navigation blocked: origin not allowed';
  }
  // Secret fields: no "after" screenshot (masking, §5.25).
  const after = tool === 'fill_secret' ? null : await shot(sp);
  const [beforeKey, afterKey] = await Promise.all([
    before ? ctx.ctl.recorder.saveImage(`scenarios/${ctx.scenarioId}/${seq}-before.jpg`, before) : null,
    after ? ctx.ctl.recorder.saveImage(`scenarios/${ctx.scenarioId}/${seq}-after.jpg`, after) : null,
  ]);
  if (afterKey) ctx.lastShotKey = afterKey;
  ctx.ctl.gate.afterAction(actionId);
  const takeover = ctx.ctl.gate.mode === 'takeover';
  await ctx.ctl.recorder.updateAction(actionId, {
    decision: approval ? 'approved' : 'auto',
    ok,
    error,
    locator,
    // Lets spec generation wait for page loads where the run did (Phase 7).
    result: { urlBefore: pathOf(urlBefore), urlAfter: pathOf(sp.page.url()) },
    shotBeforeKey: beforeKey,
    shotAfterKey: afterKey,
    startedAt,
    finishedAt: new Date(),
  });
  const screenshotUrl = afterKey ? await ctx.ctl.recorder.imageUrl(afterKey) : null;
  ctx.ctl.emit({
    type: 'action.completed',
    actionId,
    ok,
    ...(error ? { error } : {}),
    ...(screenshotUrl ? { screenshotUrl } : {}),
  });
  if (takeover) return { kind: 'result', text: 'Paused for human takeover.' };

  const snap = await freshSnapshot(sp);
  return ok
    ? { kind: 'result', text: `ok\n\n${snap}` }
    : { kind: 'result', text: `Action failed: ${error}\n\n${snap}`, isError: true };
}

function pathOf(u: string): string {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
}

async function executeReadTool(
  ctx: ToolContext,
  tool: ToolName,
  input: Record<string, unknown>,
): Promise<ToolOutcome> {
  const { sp } = ctx;
  switch (tool) {
    case 'snapshot': {
      const snap = await freshSnapshot(sp);
      if (input.screenshot) {
        const img = await sp.page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
        if (img) return { kind: 'result', text: snap, image: img };
      }
      return { kind: 'result', text: snap };
    }
    case 'wait_for': {
      const timeout = Number(input.timeoutMs ?? 5000);
      if (typeof input.text === 'string' && input.text) {
        try {
          await sp.page.getByText(input.text).first().waitFor({ state: 'visible', timeout });
          return { kind: 'result', text: `"${input.text}" is visible` };
        } catch {
          return {
            kind: 'result',
            text: `"${input.text}" did not appear within ${timeout}ms`,
            isError: true,
          };
        }
      }
      await sp.page.waitForTimeout(timeout);
      return { kind: 'result', text: `waited ${timeout}ms` };
    }
    case 'check':
      return runCheck(ctx, input);
    case 'ask_human': {
      const q = ctx.ctl.gate.askHuman(ctx.askHumanTimeoutMs);
      const question = String(input.question);
      ctx.ctl.question = { questionId: q.questionId, scenarioId: ctx.scenarioId, question };
      ctx.ctl.emit({
        type: 'human.question',
        questionId: q.questionId,
        scenarioId: ctx.scenarioId,
        question,
      });
      const answer = await q.answer;
      ctx.ctl.question = null;
      ctx.ctl.emit({ type: 'human.question_closed', questionId: q.questionId });
      if (ctx.ctl.gate.aborted) return { kind: 'stop', reason: 'aborted', message: 'run aborted' };
      if (ctx.ctl.gate.skipRequested)
        return { kind: 'stop', reason: 'skipped', message: 'scenario skipped by reviewer' };
      if (answer === null) return { kind: 'stop', reason: 'blocked', message: 'ask_human timed out' };
      ctx.ctl.rememberNote({
        kind: 'answer',
        question,
        text: answer,
        scenario: ctx.ctl.scenarios.get(ctx.scenarioId)?.title,
      });
      return { kind: 'result', text: `Human answered: ${answer}` };
    }
    case 'finish_scenario':
      return {
        kind: 'finish',
        verdict: input.verdict as 'pass' | 'fail' | 'blocked',
        summary: String(input.summary),
        observations: (input.observations as string[] | undefined) ?? [],
      };
    default:
      return { kind: 'result', text: `unsupported tool ${tool}`, isError: true };
  }
}

async function runCheck(ctx: ToolContext, input: Record<string, unknown>): Promise<ToolOutcome> {
  const { sp } = ctx;
  const kind = String(input.kind);
  const expected = String(input.expected);
  let pass = false;
  let actual = '';
  let locator: string | null = null;
  try {
    switch (kind) {
      case 'text_visible': {
        const n = await sp.page.getByText(expected).filter({ visible: true }).count();
        pass = n > 0;
        actual = pass ? `visible (${n} match${n > 1 ? 'es' : ''})` : 'not visible';
        break;
      }
      case 'element_visible': {
        const el = sp.refs.element(String(input.ref));
        pass = await sp.refs.locator(sp.page, el.ref).isVisible();
        actual = pass ? 'visible' : 'hidden';
        locator = await stableLocator(sp.page, el).catch(() => null);
        break;
      }
      case 'element_value': {
        const el = sp.refs.element(String(input.ref));
        const loc = sp.refs.locator(sp.page, el.ref);
        actual = ['input', 'textarea', 'select'].includes(el.tag)
          ? await loc.inputValue()
          : ((await loc.textContent()) ?? '').trim();
        pass = actual === expected || actual.includes(expected);
        locator = await stableLocator(sp.page, el).catch(() => null);
        break;
      }
      case 'url_matches': {
        actual = sp.page.url();
        let re: RegExp;
        try {
          re = new RegExp(expected);
        } catch {
          re = new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        }
        pass = re.test(actual);
        break;
      }
      case 'element_count': {
        if (!input.role) return { kind: 'result', text: 'element_count requires "role"', isError: true };
        const role = String(input.role) as Parameters<typeof sp.page.getByRole>[0];
        const opts = input.name ? { name: String(input.name) } : {};
        const n = await sp.page.getByRole(role, opts).count();
        actual = String(n);
        pass = n === Number(expected);
        locator = `page.getByRole('${String(input.role)}'${input.name ? `, { name: ${JSON.stringify(String(input.name))} }` : ''})`;
        break;
      }
    }
  } catch (e) {
    return { kind: 'result', text: (e as Error).message, isError: true };
  }
  const id = randomUUID();
  ctx.checks.push({ kind, expected, actual, pass, actionId: id });
  // Checks are recorded as (non-gated) actions so spec generation can turn them into expect() lines.
  const seq = ctx.nextSeq();
  await ctx.ctl.recorder
    .insertAction({
      scenarioId: ctx.scenarioId,
      seq,
      tool: 'check',
      args: input,
      reason: String(input.reason ?? ''),
      risk: 'low',
      targetLabel: null,
      requiresApproval: false,
    })
    .then((aid) =>
      ctx.ctl.recorder.updateAction(aid, {
        ok: pass,
        decision: 'auto',
        locator,
        result: { kind, expected, actual, pass },
        finishedAt: new Date(),
      }),
    );
  ctx.ctl.agentText(
    ctx.scenarioId,
    `${pass ? '✅' : '❌'} check ${kind}: expected ${JSON.stringify(expected)} — actual ${JSON.stringify(actual)}`,
  );
  return { kind: 'result', text: JSON.stringify({ pass, actual }) };
}
