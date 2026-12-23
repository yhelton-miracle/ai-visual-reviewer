// Phase-2 CLI: run a plan against a URL in a headed browser and drive it from the keyboard.
//
//   pnpm --filter @air/worker cli --url http://localhost:5174 --plan fixtures/demo-plan.json \
//     --scripted fixtures/demo-script.json --setup fixtures/demo-auth.setup.ts \
//     --secret TEST_USER_EMAIL=demo@example.com --secret TEST_USER_PASSWORD=demo1234
//
// Without --scripted it calls the real Claude API (needs ANTHROPIC_API_KEY). `--auto` approves every
// action and starts every feature without asking (CI smoke runs).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import {
  defaultConfig,
  parseConfig,
  Plan,
  type ClientMessageBody,
  type ClientMessage,
  type ServerMessage,
  envelope,
} from '@air/shared';
import { AnthropicLlmClient } from './llm/anthropic.ts';
import { LlmScript, ScriptedLlmClient } from './llm/scripted.ts';
import type { LlmClient } from './llm/types.ts';
import type { RunController } from './run/controller.ts';
import { executeRun } from './run/execute.ts';
import { MemoryRecorder } from './run/recorder.ts';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    plan: { type: 'string' },
    config: { type: 'string' },
    scripted: { type: 'string' },
    setup: { type: 'string' },
    secret: { type: 'string', multiple: true, default: [] },
    headless: { type: 'boolean', default: false },
    auto: { type: 'boolean', default: false },
    continuous: { type: 'boolean', default: false },
    speed: { type: 'string' },
    model: { type: 'string' },
    artifacts: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

// ── tiny ANSI kit ────────────────────────────────────────────────────────────
const tty = process.stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c('2');
const bold = c('1');
const pink = c('38;5;212');
const violet = c('38;5;141');
const green = c('38;5;114');
const red = c('38;5;203');
const amber = c('38;5;221');
const cyan = c('38;5;117');
const say = (s = '') => process.stdout.write(`${s}\n`);

const HELP = `${pink('✿ AI Visual Reviewer')} ${dim('— CLI')}

  --url <url>          preview URL (required)
  --plan <file>        plan JSON (required in this phase; the planner comes later)
  --config <file>      .ai-review.yml (defaults otherwise)
  --scripted <file>    use a scripted LLM instead of the Claude API
  --setup <file>       auth setup script (default export (page, secrets))
  --secret NAME=value  repeatable; values never reach the model
  --continuous         no feature briefings, just run everything
  --auto               approve everything, start every feature (CI)
  --speed <ms>         delay before each action
  --headless           hide the browser

${bold('keys')}  space play/pause · n step · a approve · r reject · i instruct · s skip scenario
      enter start feature · S skip feature · R re-run feature · > next feature
      c comment · t take over / hand back · + / - speed · q abort · ? help`;

if (args.help || !args.url || !args.plan) {
  say(HELP);
  process.exit(args.help ? 0 : 1);
}

const config = args.config ? parseConfig(readFileSync(resolve(args.config), 'utf8')) : defaultConfig();
if (args.continuous) config.review.mode = 'continuous';
if (args.speed) config.review.stepDelayMs = Number(args.speed);
if (args.auto) config.review.startMode = 'playing';
const plan = Plan.parse(JSON.parse(readFileSync(resolve(args.plan), 'utf8')));
const secrets = new Map(
  (args.secret ?? []).map((kv) => {
    const i = kv.indexOf('=');
    if (i < 1) throw new Error(`--secret expects NAME=value, got ${kv.split('=')[0]}`);
    return [kv.slice(0, i), kv.slice(i + 1)] as const;
  }),
);

let llm: LlmClient;
if (args.scripted) {
  llm = new ScriptedLlmClient(LlmScript.parse(JSON.parse(readFileSync(resolve(args.scripted), 'utf8'))));
} else {
  if (!process.env.ANTHROPIC_API_KEY)
    say(amber('! ANTHROPIC_API_KEY is not set; the SDK will try other credentials (ant auth login).'));
  llm = new AnthropicLlmClient();
}

// ── state + input ────────────────────────────────────────────────────────────
const recorder = new MemoryRecorder();
let ctl: RunController | null = null;
let prompting = false;
const ME = 'cli';

function send(body: ClientMessageBody) {
  if (!ctl) return;
  void ctl.handle(ME, envelope(ctl.runId, body) as ClientMessage);
}

function ask(question: string): Promise<string> {
  prompting = true;
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((done) =>
    rl.question(violet(`  ${question} › `), (answer) => {
      rl.close();
      prompting = false;
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
      process.stdin.resume();
      done(answer.trim());
    }),
  );
}

async function onKey(key: string) {
  if (!ctl || prompting) return;
  const g = ctl.gate;
  const pendingId = g.state.pending?.id;
  switch (key) {
    case ' ':
      return send({ type: 'control', cmd: g.mode === 'paused' ? 'play' : 'pause' });
    case 'n':
      return send({ type: 'control', cmd: 'step' });
    case 'a':
      if (pendingId) send({ type: 'decision', actionId: pendingId, approve: true });
      return;
    case 'r':
      if (pendingId) {
        const reason = await ask('why reject? (optional)');
        send({ type: 'decision', actionId: pendingId, approve: false, ...(reason ? { reason } : {}) });
      }
      return;
    case 'i': {
      const text = await ask('instruction for the agent');
      if (text) send({ type: 'instruct', text });
      return;
    }
    case 's':
      return send({ type: 'control', cmd: 'skip_scenario' });
    case '\r':
    case '\n':
      if (g.mode === 'briefing') send({ type: 'control', cmd: 'start_feature' });
      else if (ctl.question) {
        const text = await ask(ctl.question.question);
        if (text) send({ type: 'answer', questionId: ctl.question.questionId, text });
      }
      return;
    case 'S': {
      const reason = await ask('skip feature — reason');
      return send({ type: 'control', cmd: 'skip_feature', reason: reason || 'skipped by reviewer' });
    }
    case 'R': {
      const instruction = await ask('re-run — extra instruction (optional)');
      return send({ type: 'control', cmd: 'rerun_feature', ...(instruction ? { instruction } : {}) });
    }
    case '>':
      return send({ type: 'control', cmd: 'next_feature' });
    case 't':
      return send({ type: 'control', cmd: g.mode === 'takeover' ? 'takeover_end' : 'takeover_start' });
    case '+':
      return send({ type: 'control', cmd: 'set_speed', speedMs: Math.max(0, g.speedMs - 250) });
    case '-':
      return send({ type: 'control', cmd: 'set_speed', speedMs: Math.min(5000, g.speedMs + 250) });
    case 'c': {
      const body = await ask('comment (what is missing / insufficient?)');
      if (!body) return;
      const fb = await recorder.createFeedback({
        featureId: ctl.currentFeatureId,
        scenarioId: ctl.currentScenarioId,
        actionId: null,
        attempt: null,
        kind: 'insufficient',
        severity: 'minor',
        body,
        screenshotKey: null,
        source: 'human',
        state: 'accepted',
        author: ME,
      });
      ctl.emit({ type: 'feedback.updated', feedback: fb });
      return;
    }
    case 'q':
    case '\u0003':
      return send({ type: 'control', cmd: 'abort' });
    case '?':
      return say(HELP);
  }
}

if (process.stdin.isTTY && !args.auto) {
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d: string) => void onKey(d));
}

// ── output ───────────────────────────────────────────────────────────────────
const verdictIcon = (v: string | null | undefined) =>
  v === 'pass'
    ? green('✔ pass')
    : v === 'fail'
      ? red('✘ fail')
      : v === 'blocked'
        ? amber('■ blocked')
        : dim('…');
const modeLabel: Record<string, string> = {
  playing: green('▶ playing'),
  paused: amber('❚❚ paused'),
  stepping: cyan('⏭ stepping'),
  awaiting_approval: pink('✋ awaiting approval — a approve · r reject'),
  awaiting_human: pink('❓ the agent has a question — press enter to answer'),
  takeover: violet('🖐 you have the browser — t to hand back'),
  briefing: violet('📋 briefing — enter to start · S skip'),
  feature_review: violet('🔎 feature done — R re-run · c comment · > next'),
  aborted: red('■ aborted'),
};

function render(m: ServerMessage) {
  switch (m.type) {
    case 'gate.mode':
      say(
        dim('  ── ') +
          (modeLabel[m.mode] ?? m.mode) +
          (m.mode === 'playing' && m.speedMs ? dim(` (${m.speedMs} ms/step)`) : ''),
      );
      if (args.auto && m.mode === 'awaiting_approval') {
        const id = ctl?.gate.state.pending?.id;
        if (id) setTimeout(() => send({ type: 'decision', actionId: id, approve: true }), 0);
      }
      if (args.auto && m.mode === 'briefing')
        setTimeout(() => send({ type: 'control', cmd: 'start_feature' }), 0);
      if (args.auto && m.mode === 'feature_review')
        setTimeout(() => send({ type: 'control', cmd: 'next_feature' }), 0);
      if (args.auto && m.mode === 'awaiting_human' && ctl?.question)
        setTimeout(
          () =>
            send({
              type: 'answer',
              questionId: ctl!.question!.questionId,
              text: 'No human available (CI). Use your best judgement.',
            }),
          0,
        );
      return;
    case 'feature.briefing': {
      const { feature: f, index, total, scenarios, attempt, estimatedMinutes } = m.briefing;
      say();
      say(
        pink(
          `  ╭─ Feature ${index + 1}/${total}${attempt > 1 ? ` · attempt ${attempt}` : ''} ─────────────────────────────`,
        ),
      );
      say(`  │ ${bold(f.title)}  ${dim(`~${estimatedMinutes} min`)}`);
      say(`  │ ${f.description}`);
      if (f.whatChanged.length) say(`  │ ${dim('what changed:')} ${f.whatChanged.join(' · ')}`);
      say(`  │ ${dim('how we test:')} ${f.howWeTest}`);
      say(`  │ ${dim('please confirm:')}`);
      for (const item of f.reviewerChecklist) say(`  │   ☐ ${item}`);
      say(
        `  │ ${dim('scenarios:')} ${scenarios.map((s) => (s.risk === 'high' ? amber(`${s.title} ⚠`) : s.title)).join(' · ')}`,
      );
      if (f.outOfScope.length) say(`  │ ${dim('out of scope:')} ${f.outOfScope.join(' · ')}`);
      say(pink('  ╰───────────────────────────────────────────────────────'));
      return;
    }
    case 'scenario.updated': {
      const s = m.scenario;
      if (s.status === 'running')
        say(`\n  ${violet('●')} ${bold(s.title)}${s.attempt > 1 ? dim(` (attempt ${s.attempt})`) : ''}`);
      else if (s.aiVerdict) say(`    ${verdictIcon(s.aiVerdict.verdict)} ${s.aiVerdict.summary}`);
      return;
    }
    case 'action.pending': {
      const a = m.action;
      const risky = a.risk === 'high' || a.requiresApproval;
      say(
        `    ${risky ? amber('⚠') : dim('→')} ${cyan(a.tool)} ${a.targetLabel ? dim(a.targetLabel) + ' ' : ''}${dim('— ' + a.reason)}`,
      );
      return;
    }
    case 'action.completed':
      if (!m.ok) say(`      ${red('✘')} ${m.error ?? 'failed'}`);
      return;
    case 'agent.text':
      for (const line of m.text.split('\n'))
        say(`    ${line.startsWith('💭') ? dim(line) : violet('│ ') + line}`);
      return;
    case 'human.question':
      say(`\n  ${pink('❓')} ${bold(m.question)}`);
      return;
    case 'feature.finished':
      say(`\n  ${pink('✿')} feature finished (attempt ${m.attempt})`);
      for (const r of m.results) say(`    ${verdictIcon(r.aiVerdict)} ${r.title}`);
      return;
    case 'feedback.updated':
      if (m.feedback)
        say(
          `    ${m.feedback.source === 'ai_suggestion' ? violet('✎ AI draft') : green('✎ note')} ${dim(m.feedback.body.split('\n')[0] ?? '')}`,
        );
      return;
    case 'log.console':
      if (m.level === 'error') say(`    ${red('console.error')} ${dim(m.text.slice(0, 200))}`);
      return;
    case 'run.cost':
      return;
    case 'run.finished':
      say(`\n  ${bold('run finished:')} ${m.status}`);
      return;
    case 'error':
      say(`  ${red('error')} ${m.message}`);
      return;
  }
}

say(
  `${pink('✿ AI Visual Reviewer')} ${dim(`· ${plan.features.length} features · ${plan.scenarios.length} scenarios · ${args.scripted ? 'scripted LLM' : 'Claude API'}`)}`,
);
if (!args.auto) say(dim('  press ? for keys'));

const result = await executeRun({
  runId: recorder.runId,
  config,
  plan,
  previewUrl: args.url,
  recorder,
  llm,
  model: args.model ?? process.env.EXECUTOR_MODEL ?? 'claude-sonnet-5-5',
  headless: args.headless,
  secrets,
  ...(args.setup ? { setupScriptPath: resolve(args.setup) } : {}),
  serverFeatures: !args.scripted,
  ...(args.artifacts ? { artifactsDir: resolve(args.artifacts), keepArtifacts: true } : {}),
  sinks: [{ send: render }],
  onController: (c) => {
    ctl = c;
  },
});

// ── summary ──────────────────────────────────────────────────────────────────
say();
say(pink('  ✿ summary'));
const features = [...recorder.features.values()].sort((a, b) => a.ord - b.ord);
for (const f of features) {
  say(`  ${bold(f.title)} ${dim(f.outcome ?? f.status)}`);
  const latest = new Map<string, typeof recorder.scenarios extends Map<string, infer S> ? S : never>();
  for (const s of recorder.scenarios.values())
    if (s.featureId === f.id && (latest.get(s.planScenarioId)?.attempt ?? 0) < s.attempt)
      latest.set(s.planScenarioId, s);
  for (const s of latest.values()) say(`    ${verdictIcon(s.aiVerdict?.verdict)} ${s.title}`);
}
const notes = recorder.feedback;
if (notes.length) {
  say(pink(`\n  ✎ ${notes.length} comment(s)`));
  for (const n of notes)
    say(
      `    ${n.source === 'ai_suggestion' ? violet('[AI draft]') : green('[you]')} ${n.body.split('\n')[0]}`,
    );
}
say(dim(`\n  cost ≈ $${recorder.cost.toFixed(4)}`));
if (result.error) say(red(`  ${result.error.message}`));

if (process.stdin.isTTY && !args.auto) process.stdin.setRawMode(false);
const failed = [...recorder.scenarios.values()].some((s) => s.status === 'failed' || s.status === 'blocked');
process.exit(result.end === 'failed' ? 2 : failed ? 1 : 0);
