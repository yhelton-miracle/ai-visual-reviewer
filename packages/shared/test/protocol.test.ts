import { checkConclusion } from '../src/report.ts';
import { describe, expect, it } from 'vitest';
import {
  ClientMessage,
  ServerMessage,
  decodeFrame,
  encodeFrame,
  envelope,
  type ClientMessageBody,
  type RunSnapshot,
  type ServerMessageBody,
} from '../src/index.ts';

const runId = '00000000-0000-4000-8000-000000000001';
const scenario = {
  id: 's',
  featureId: 'f',
  planScenarioId: 'p',
  attempt: 1,
  ord: 0,
  title: 't',
  status: 'pending' as const,
  aiVerdict: {
    verdict: 'fail' as const,
    summary: 'x',
    observations: [],
    checks: [{ kind: 'text_visible', expected: 'a', actual: 'b', pass: false }],
  },
  humanVerdict: null,
  humanNote: null,
};
const feature = {
  id: 'f',
  planFeatureId: 'pf',
  ord: 0,
  title: 'F',
  status: 'briefing' as const,
  attempts: 0,
  outcome: null,
  checklist: [{ item: 'i', state: 'unset' as const }],
  clickupTaskIds: ['abc'],
  skipReason: null,
};
const action = {
  id: 'a',
  scenarioId: 's',
  seq: 1,
  tool: 'click',
  args: { ref: 'e1-1' },
  reason: 'r',
  risk: 'low' as const,
  targetLabel: 'Save',
  requiresApproval: false,
};
const planFeature = {
  id: 'pf',
  title: 'F',
  description: 'd',
  whatChanged: ['w'],
  howWeTest: 'h',
  reviewerChecklist: ['c'],
  outOfScope: [],
  clickupTaskIds: [],
  relatedFiles: [],
};
const briefing = {
  feature: planFeature,
  featureRowId: 'f',
  index: 0,
  total: 3,
  scenarios: [{ id: 's', title: 't', risk: 'high' as const }],
  attempt: 1,
  estimatedMinutes: 2,
};
const feedback = {
  id: 'fb',
  runId,
  featureId: 'f',
  scenarioId: null,
  actionId: null,
  attempt: 1,
  kind: 'bug' as const,
  severity: 'major' as const,
  body: 'b',
  checklistItem: null,
  screenshotKey: null,
  videoTsMs: 1200,
  source: 'human' as const,
  state: 'accepted' as const,
  author: 'me',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const snapshot: RunSnapshot = {
  status: 'running',
  mode: 'paused',
  speedMs: 800,
  scenarios: [scenario],
  features: [feature],
  currentScenarioId: 's',
  currentFeatureId: 'f',
  pendingAction: action,
  question: { questionId: 'q', scenarioId: 's', question: '?' },
  briefing,
  featureResults: [{ scenarioId: 's', title: 't', aiVerdict: 'pass', summary: 'ok', failedChecks: [] }],
  logs: [
    { kind: 'console', ts: 1, level: 'error', text: 'x', url: 'u' },
    { kind: 'network', ts: 1, method: 'GET', url: 'u', status: 500 },
  ],
  frameMeta: { deviceWidth: 1280, deviceHeight: 800, pageScaleFactor: 1, offsetTop: 0 },
  viewers: 2,
  costUsd: 0.12,
};

const serverBodies: ServerMessageBody[] = [
  { type: 'run.snapshot', snapshot },
  { type: 'run.status', status: 'paused' },
  { type: 'gate.mode', mode: 'feature_review', speedMs: 0 },
  { type: 'frame.meta', meta: { deviceWidth: 1, deviceHeight: 1, pageScaleFactor: 1, offsetTop: 0 } },
  { type: 'scenario.updated', scenario },
  { type: 'feature.updated', feature },
  { type: 'action.pending', action },
  { type: 'action.started', actionId: 'a' },
  { type: 'action.completed', actionId: 'a', ok: false, error: 'boom', screenshotUrl: 'https://x' },
  { type: 'agent.text', scenarioId: 's', text: 'thinking' },
  { type: 'human.question', questionId: 'q', scenarioId: 's', question: '?' },
  { type: 'human.question_closed', questionId: 'q' },
  { type: 'log.console', level: 'warn', text: 't', url: 'u' },
  { type: 'log.network', method: 'POST', url: 'u', status: null, failure: 'net::ERR' },
  { type: 'viewers.count', count: 3 },
  { type: 'run.finished', status: 'awaiting_review' },
  { type: 'run.cost', costUsd: 1.5 },
  { type: 'feature.briefing', briefing },
  {
    type: 'feature.finished',
    featureId: 'f',
    attempt: 2,
    results: [
      {
        scenarioId: 's',
        title: 't',
        aiVerdict: 'fail',
        summary: 'no',
        failedChecks: [{ expected: 'a', actual: 'b' }],
      },
    ],
  },
  { type: 'feedback.updated', feedback },
  { type: 'feedback.updated', feedbackId: 'fb', deleted: true },
  {
    type: 'delivery.updated',
    submissionId: 'sub',
    delivery: {
      id: 'd',
      submissionId: 'sub',
      target: 'slack',
      targetRef: 'C1',
      status: 'sent',
      externalUrl: null,
      attempts: 1,
      lastError: null,
      updatedAt: 'now',
    },
  },
  { type: 'worker.request_snapshot' },
  { type: 'worker.online', online: true },
  { type: 'error', message: 'nope' },
];

const clientBodies: ClientMessageBody[] = [
  ...(
    [
      'play',
      'pause',
      'step',
      'abort',
      'skip_scenario',
      'takeover_start',
      'takeover_end',
      'start_feature',
      'next_feature',
    ] as const
  ).map((cmd) => ({ type: 'control' as const, cmd })),
  { type: 'control', cmd: 'set_speed', speedMs: 1500 },
  { type: 'control', cmd: 'skip_feature', featureId: 'f', reason: 'not ready' },
  { type: 'control', cmd: 'rerun_feature', featureId: 'f', instruction: 'use a long name' },
  { type: 'decision', actionId: 'a', approve: false, reason: 'no' },
  { type: 'instruct', text: 'go to settings' },
  { type: 'answer', questionId: 'q', text: 'Looks correct' },
  { type: 'input.mouse', kind: 'down', x: 10, y: 20, button: 'left', clickCount: 1 },
  { type: 'input.wheel', x: 1, y: 2, deltaX: 0, deltaY: 120 },
  { type: 'input.key', kind: 'down', key: 'a', code: 'KeyA', text: 'a', modifiers: 0 },
];

describe('protocol', () => {
  it('round-trips every server message type', () => {
    const types = new Set<string>();
    for (const body of serverBodies) {
      const msg = envelope(runId, body);
      const parsed = ServerMessage.parse(JSON.parse(JSON.stringify(msg)));
      expect(parsed).toEqual(msg);
      types.add(body.type);
    }
    const all = ServerMessage.options.map((o) => o.shape.type.value);
    expect([...types].sort()).toEqual([...new Set(all)].sort());
  });

  it('round-trips every client message type', () => {
    const types = new Set<string>();
    for (const body of clientBodies) {
      const msg = envelope(runId, body);
      expect(ClientMessage.parse(JSON.parse(JSON.stringify(msg)))).toEqual(msg);
      types.add(body.type);
    }
    expect([...types].sort()).toEqual(ClientMessage.options.map((o) => o.shape.type.value).sort());
  });

  it('rejects malformed and unknown messages', () => {
    expect(ClientMessage.safeParse({ v: 1, runId, ts: 1, type: 'control', cmd: 'explode' }).success).toBe(
      false,
    );
    expect(ClientMessage.safeParse({ v: 2, runId, ts: 1, type: 'control', cmd: 'play' }).success).toBe(false);
    expect(ServerMessage.safeParse({ v: 1, runId, ts: 1, type: 'nope' }).success).toBe(false);
  });

  it('encodes and decodes binary frames', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
    const f = decodeFrame(encodeFrame(4_000_000_000, jpeg));
    expect(f?.seq).toBe(4_000_000_000);
    expect([...f!.jpeg]).toEqual([...jpeg]);
    expect(decodeFrame(new Uint8Array([2, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('checkConclusion', () => {
  const s = (
    id: string,
    attempt: number,
    ai: 'pass' | 'fail' | 'blocked' | null,
    human: 'pass' | 'fail' | null,
  ) => ({
    planScenarioId: id,
    featureId: 'f',
    attempt,
    aiVerdict: ai ? { verdict: ai, summary: '', observations: [], checks: [] } : null,
    humanVerdict: human,
  });
  it('follows §5.20 and only counts the latest attempt', () => {
    expect(checkConclusion([])).toBe('neutral');
    expect(checkConclusion([s('a', 1, 'pass', null)])).toBe('neutral');
    expect(checkConclusion([s('a', 1, 'fail', null)])).toBe('failure');
    expect(checkConclusion([s('a', 1, 'fail', 'pass')])).toBe('success');
    expect(checkConclusion([s('a', 1, 'pass', 'pass'), s('b', 1, 'pass', 'fail')])).toBe('failure');
    expect(checkConclusion([s('a', 1, 'fail', null), s('a', 2, 'pass', 'pass')])).toBe('success');
  });
});
