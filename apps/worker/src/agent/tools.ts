import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { originAllowed, Risk as RiskEnum, type CheckResult, type Platform, type Risk } from '@air/shared';
import { StaleRefError } from '../browser/snapshot.ts';
import { resolveUrl } from '../browser/web-surface.ts';
import type { CheckKind, Surface, SurfaceAction, SurfaceElement } from '../surface/types.ts';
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
    direction: z.enum(['up', 'down', 'left', 'right']),
    ref: ref
      .optional()
      .describe('scroll inside this element (a carousel, a side-scrolling list); omit for the whole screen'),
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
  scroll: 'Scroll the page, or with ref the element under it (left/right for side-scrolling content).',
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

/** Descriptions that differ when the agent drives a native app (Phase 10). */
const APP_DESCRIPTIONS: Partial<Record<ToolName, string>> = {
  snapshot:
    'List the elements on the current app screen with refs. Mutating tools return a fresh snapshot automatically.',
  navigate:
    'Open a deep link (for example "myapp://orders/1"), or "/" to relaunch the app at its start screen.',
  click: 'Tap an element by ref.',
  fill: 'Tap a text field and type a value (replaces its text).',
  press_key:
    'Press a device key: "Back" (Android), "Home", "Enter". On macOS also "Escape", "Tab" or a shortcut like "cmd+w".',
  scroll:
    'Swipe to scroll the screen; with ref, swipe inside that element. left/right swipe sideways (carousels, pagers): "right" shows the next item.',
  check:
    'Deterministic assertion. Use one for every expected result. Kinds: text_visible(expected text), element_visible(ref), element_value(ref, expected value), element_count(role = element type from the snapshot, name?, expected number). url_matches is not available in apps.',
};

export function toolDefinitions(platform: Platform = 'web'): LlmTool[] {
  return toolsFor(platform).map((name) => {
    const schema = z.toJSONSchema(ToolInputs[name], { io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    const description = (platform !== 'web' && APP_DESCRIPTIONS[name]) || DESCRIPTIONS[name];
    return { name, description, input_schema: schema as LlmTool['input_schema'] };
  });
}

// ------------------------------------------------------------------------------------------------

export interface ToolContext {
  ctl: RunController;
  surface: Surface;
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
  const { surface } = ctx;
  if (!toolsFor(surface.platform).includes(tool))
    return {
      kind: 'result',
      text: `${tool} is not available when testing a ${surface.platform} app`,
      isError: true,
    };

  if (!MUTATING.has(tool)) return executeReadTool(ctx, tool, input);

  // ---- mutating: resolve target, gate, act, record ----
  let el: SurfaceElement | null = null;
  if (typeof input.ref === 'string') {
    try {
      el = surface.element(input.ref);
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
  if (tool === 'navigate' && surface.platform === 'web') {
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
  await surface.highlight(el?.ref ?? null, label, approval);

  const decision = await ctx.ctl.gate.beforeAction({ id: actionId, requiresApproval: approval });
  ctx.ctl.pendingAction = null;

  if (!decision.proceed) {
    await surface.clearHighlight();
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
        text: `${decision.reason}\n\nFresh snapshot:\n${await surface.snapshot()}`,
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
  const before = await surface.screenshot();
  const locator = el ? await surface.locatorFor(el) : null;
  await surface.clearHighlight();
  surface.takeBlockedNavigation();
  const urlBefore = surface.location();

  let ok = true;
  let error: string | null = null;
  try {
    await surface.perform(toAction(tool, el, input, ctx.secrets));
    if (tool === 'fill_secret') ctx.usedSecrets.add(String(input.secret));
    await surface.settle(tool);
  } catch (e) {
    ok = false;
    error = e instanceof StaleRefError ? e.message : (e as Error).message.split('\n')[0]!.slice(0, 500);
  }
  if (surface.takeBlockedNavigation()) {
    ok = false;
    error = 'navigation blocked: origin not allowed';
  }
  // Secret fields: no "after" screenshot (masking, §5.25).
  const after = tool === 'fill_secret' ? null : await surface.screenshot();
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
    result: { urlBefore: pathOf(urlBefore), urlAfter: pathOf(surface.location()) },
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

  const snap = await surface.snapshot();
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
  const { surface } = ctx;
  switch (tool) {
    case 'snapshot': {
      const snap = await surface.snapshot();
      if (input.screenshot) {
        const img = await surface.screenshot(60);
        if (img) return { kind: 'result', text: snap, image: img };
      }
      return { kind: 'result', text: snap };
    }
    case 'wait_for': {
      const timeout = Number(input.timeoutMs ?? 5000);
      if (typeof input.text === 'string' && input.text) {
        return (await surface.waitForText(input.text, timeout))
          ? { kind: 'result', text: `"${input.text}" is visible` }
          : { kind: 'result', text: `"${input.text}" did not appear within ${timeout}ms`, isError: true };
      }
      await surface.wait(timeout);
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
  const kind = String(input.kind) as CheckKind;
  const expected = String(input.expected);
  let pass = false;
  let actual = '';
  let locator: string | null = null;
  try {
    ({ pass, actual, locator } = await ctx.surface.check(kind, {
      expected,
      ...(typeof input.ref === 'string' ? { ref: input.ref } : {}),
      ...(typeof input.role === 'string' ? { role: input.role } : {}),
      ...(typeof input.name === 'string' ? { name: input.name } : {}),
    }));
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

/** Maps a validated tool call to the surface action (the secret value is injected here, never logged). */
function toAction(
  tool: ToolName,
  el: SurfaceElement | null,
  input: Record<string, unknown>,
  secrets: Map<string, string>,
): SurfaceAction {
  const need = () => {
    if (!el) throw new Error(`${tool} needs a ref`);
    return el;
  };
  switch (tool) {
    case 'navigate':
      return { tool, path: String(input.path) };
    case 'click':
    case 'hover':
      return { tool, el: need() };
    case 'fill':
      return { tool, el: need(), value: String(input.value), secret: false };
    case 'fill_secret':
      return { tool: 'fill', el: need(), value: secrets.get(String(input.secret))!, secret: true };
    case 'select_option':
      return { tool, el: need(), value: String(input.value) };
    case 'press_key':
      return { tool, key: String(input.key) };
    case 'scroll':
      return {
        tool,
        direction: (['up', 'left', 'right'] as const).find((d) => d === input.direction) ?? 'down',
        amount: Number(input.amount ?? 600),
        ...(el ? { el } : {}),
      };
    default:
      throw new Error(`${tool} is not an action`);
  }
}

/** Apps have no hover, <select> or URL: those tools are left out of their tool list. */
const APP_EXCLUDED: ReadonlySet<ToolName> = new Set(['hover', 'select_option']);

export function toolsFor(platform: Platform): ToolName[] {
  const all = Object.keys(ToolInputs) as ToolName[];
  return platform === 'web' ? all : all.filter((t) => !APP_EXCLUDED.has(t));
}
