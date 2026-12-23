import { z } from 'zod';
import { ActionView, DeliveryView, FeatureView, FeedbackView, ScenarioView } from './domain.ts';
import { AiVerdictKind, GateMode, Risk, RunStatus } from './enums.ts';
import { PlanFeature } from './plan.ts';

export const PROTOCOL_VERSION = 1 as const;

const base = { v: z.literal(PROTOCOL_VERSION), runId: z.string(), ts: z.number() };

export const FrameMeta = z.object({
  deviceWidth: z.number(),
  deviceHeight: z.number(),
  pageScaleFactor: z.number(),
  offsetTop: z.number(),
});
export type FrameMeta = z.infer<typeof FrameMeta>;

export const LogEntry = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('console'),
    ts: z.number(),
    level: z.string(),
    text: z.string(),
    url: z.string(),
  }),
  z.object({
    kind: z.literal('network'),
    ts: z.number(),
    method: z.string(),
    url: z.string(),
    status: z.number().nullable(),
    failure: z.string().optional(),
  }),
  z.object({ kind: z.literal('agent'), ts: z.number(), scenarioId: z.string(), text: z.string() }),
  z.object({ kind: z.literal('system'), ts: z.number(), text: z.string() }),
]);
export type LogEntry = z.infer<typeof LogEntry>;

export const BriefingPayload = z.object({
  feature: PlanFeature,
  featureRowId: z.string(),
  index: z.number(),
  total: z.number(),
  scenarios: z.array(z.object({ id: z.string(), title: z.string(), risk: Risk })),
  attempt: z.number(),
  estimatedMinutes: z.number(),
});
export type BriefingPayload = z.infer<typeof BriefingPayload>;

export const FeatureResult = z.object({
  scenarioId: z.string(),
  title: z.string(),
  aiVerdict: AiVerdictKind.nullable(),
  summary: z.string(),
  failedChecks: z.array(z.object({ expected: z.string(), actual: z.string() })),
});
export type FeatureResult = z.infer<typeof FeatureResult>;

export const PendingQuestion = z.object({
  questionId: z.string(),
  scenarioId: z.string(),
  question: z.string(),
});

export const RunSnapshot = z.object({
  status: RunStatus,
  mode: GateMode,
  speedMs: z.number(),
  scenarios: z.array(ScenarioView),
  features: z.array(FeatureView),
  currentScenarioId: z.string().nullable(),
  currentFeatureId: z.string().nullable(),
  pendingAction: ActionView.nullable(),
  question: PendingQuestion.nullable(),
  briefing: BriefingPayload.nullable(),
  featureResults: z.array(FeatureResult).nullable(),
  logs: z.array(LogEntry),
  frameMeta: FrameMeta.nullable(),
  viewers: z.number(),
  costUsd: z.number(),
});
export type RunSnapshot = z.infer<typeof RunSnapshot>;

// ---------- Worker/Hub → Viewer ----------
export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('run.snapshot'), snapshot: RunSnapshot }),
  z.object({ ...base, type: z.literal('run.status'), status: RunStatus }),
  z.object({ ...base, type: z.literal('gate.mode'), mode: GateMode, speedMs: z.number() }),
  z.object({ ...base, type: z.literal('frame.meta'), meta: FrameMeta }),
  z.object({ ...base, type: z.literal('scenario.updated'), scenario: ScenarioView }),
  z.object({ ...base, type: z.literal('feature.updated'), feature: FeatureView }),
  z.object({ ...base, type: z.literal('action.pending'), action: ActionView }),
  z.object({
    ...base,
    type: z.literal('action.started'),
    actionId: z.string(),
  }),
  z.object({
    ...base,
    type: z.literal('action.completed'),
    actionId: z.string(),
    ok: z.boolean(),
    error: z.string().optional(),
    screenshotUrl: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal('agent.text'), scenarioId: z.string(), text: z.string() }),
  z.object({
    ...base,
    type: z.literal('human.question'),
    questionId: z.string(),
    scenarioId: z.string(),
    question: z.string(),
  }),
  z.object({ ...base, type: z.literal('human.question_closed'), questionId: z.string() }),
  z.object({ ...base, type: z.literal('log.console'), level: z.string(), text: z.string(), url: z.string() }),
  z.object({
    ...base,
    type: z.literal('log.network'),
    method: z.string(),
    url: z.string(),
    status: z.number().nullable(),
    failure: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal('viewers.count'), count: z.number() }),
  z.object({ ...base, type: z.literal('run.finished'), status: RunStatus }),
  z.object({ ...base, type: z.literal('run.cost'), costUsd: z.number() }),
  z.object({ ...base, type: z.literal('feature.briefing'), briefing: BriefingPayload }),
  z.object({
    ...base,
    type: z.literal('feature.finished'),
    featureId: z.string(),
    attempt: z.number(),
    results: z.array(FeatureResult),
  }),
  // `{ feedback }` on upsert, `{ feedbackId, deleted: true }` on delete
  z.object({
    ...base,
    type: z.literal('feedback.updated'),
    feedback: FeedbackView.optional(),
    feedbackId: z.string().optional(),
    deleted: z.literal(true).optional(),
  }),
  z.object({
    ...base,
    type: z.literal('delivery.updated'),
    submissionId: z.string(),
    delivery: DeliveryView,
  }),
  z.object({ ...base, type: z.literal('worker.request_snapshot') }),
  // hub → viewers: is a worker attached to this run right now?
  z.object({ ...base, type: z.literal('worker.online'), online: z.boolean() }),
  z.object({ ...base, type: z.literal('error'), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

// ---------- Viewer → Hub → Worker ----------
export const ControlCmd = z.enum([
  'play',
  'pause',
  'step',
  'abort',
  'skip_scenario',
  'takeover_start',
  'takeover_end',
  'set_speed',
  'start_feature',
  'skip_feature',
  'rerun_feature',
  'next_feature',
]);
export type ControlCmd = z.infer<typeof ControlCmd>;

export const Modifiers = z.int().min(0).max(15); // CDP bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8

export const ClientMessage = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('control'),
    cmd: ControlCmd,
    speedMs: z.number().min(0).max(5000).optional(),
    featureId: z.string().optional(),
    instruction: z.string().max(2000).optional(),
    reason: z.string().max(2000).optional(),
  }),
  z.object({
    ...base,
    type: z.literal('decision'),
    actionId: z.string(),
    approve: z.boolean(),
    reason: z.string().max(2000).optional(),
  }),
  z.object({ ...base, type: z.literal('instruct'), text: z.string().min(1).max(2000) }),
  z.object({ ...base, type: z.literal('answer'), questionId: z.string(), text: z.string().min(1).max(4000) }),
  z.object({
    ...base,
    type: z.literal('input.mouse'),
    kind: z.enum(['move', 'down', 'up']),
    x: z.number(),
    y: z.number(),
    button: z.enum(['none', 'left', 'middle', 'right']),
    clickCount: z.int().min(0).max(3),
  }),
  z.object({
    ...base,
    type: z.literal('input.wheel'),
    x: z.number(),
    y: z.number(),
    deltaX: z.number(),
    deltaY: z.number(),
  }),
  z.object({
    ...base,
    type: z.literal('input.key'),
    kind: z.enum(['down', 'up']),
    key: z.string().max(32),
    code: z.string().max(32),
    text: z.string().max(4).optional(),
    modifiers: Modifiers,
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Hub → worker meta messages (not from viewers). */
export const HubToWorkerMessage = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('viewers.count'), count: z.number() }),
  z.object({ ...base, type: z.literal('worker.request_snapshot') }),
]);

/** Commands as seen by the worker: viewer message + actor injected by the hub. */
export const RelayedClientMessage = z.object({ actor: z.string(), message: ClientMessage });
export type RelayedClientMessage = z.infer<typeof RelayedClientMessage>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ServerMessageBody = DistributiveOmit<ServerMessage, 'v' | 'runId' | 'ts'>;
export type ClientMessageBody = DistributiveOmit<ClientMessage, 'v' | 'runId' | 'ts'>;

export function envelope<T extends object>(runId: string, body: T): T & { v: 1; runId: string; ts: number } {
  return { v: PROTOCOL_VERSION, runId, ts: Date.now(), ...body };
}

// ---------- Binary frames ----------
export const FRAME_TYPE_JPEG = 0x01;

export function encodeFrame(seq: number, jpeg: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + jpeg.byteLength);
  out[0] = FRAME_TYPE_JPEG;
  new DataView(out.buffer).setUint32(1, seq >>> 0, false);
  out.set(jpeg, 5);
  return out;
}

export function decodeFrame(buf: ArrayBuffer | Uint8Array): { seq: number; jpeg: Uint8Array } | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 5 || u8[0] !== FRAME_TYPE_JPEG) return null;
  const seq = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(1, false);
  return { seq, jpeg: u8.subarray(5) };
}
