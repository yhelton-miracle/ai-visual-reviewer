import type { AiReviewConfig, Plan } from '@air/shared';
import { BrowserSession } from '../browser/session.ts';
import { runPlan, type RunEnd } from '../agent/runner.ts';
import type { LlmClient } from '../llm/types.ts';
import { redactingClient } from '../llm/redact.ts';
import { RunController, type RunSink } from './controller.ts';
import type { Recorder } from './recorder.ts';
import type { NetGuard } from '../browser/net-guard.ts';

export interface ExecuteParams {
  runId: string;
  config: AiReviewConfig;
  plan: Plan;
  previewUrl: string;
  recorder: Recorder;
  llm: LlmClient;
  model: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  headless: boolean;
  secrets: Map<string, string>;
  setupScriptPath?: string;
  sinks?: RunSink[];
  serverFeatures: boolean;
  fromFeatureId?: string;
  artifactsDir?: string;
  keepArtifacts?: boolean;
  /** Phase 9.6: block requests to private addresses. */
  netGuard?: NetGuard;
  /** Called once the controller exists (wire transports, screencast, keyboard…). */
  onController?: (ctl: RunController, session: BrowserSession) => void | Promise<void>;
  signal?: AbortSignal;
}

export async function executeRun(
  p: ExecuteParams,
): Promise<{ end: RunEnd | 'failed'; ctl: RunController; error?: Error }> {
  const ctl = new RunController({ runId: p.runId, config: p.config, plan: p.plan, recorder: p.recorder });
  for (const s of p.sinks ?? []) ctl.addSink(s);
  const session = new BrowserSession({
    headless: p.headless,
    previewUrl: p.previewUrl,
    allowedOrigins: p.config.allowedOrigins,
    logs: {
      console: (l, t, u) => ctl.consoleLog(l, t, u),
      network: (m, u, s, f) => ctl.networkLog(m, u, s, f),
    },
    ...(p.setupScriptPath ? { setupScriptPath: p.setupScriptPath } : {}),
    secrets: p.secrets,
    ...(p.artifactsDir ? { artifactsDir: p.artifactsDir } : {}),
    ...(p.netGuard ? { netGuard: p.netGuard } : {}),
  });
  const onAbort = () => ctl.gate.abort();
  p.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await p.onController?.(ctl, session);
    ctl.setStatus('running');
    await session.start();
    const end = await runPlan(ctl, {
      llm: redactingClient(p.llm, p.secrets),
      model: p.model,
      effort: p.effort ?? 'medium',
      session,
      previewUrl: p.previewUrl,
      secrets: p.secrets,
      usedSecrets: new Set(),
      runDeadline: Date.now() + p.config.limits.maxRunMinutes * 60_000,
      serverFeatures: p.serverFeatures,
      ...(p.signal ? { signal: p.signal } : {}),
      ...(p.fromFeatureId ? { fromFeatureId: p.fromFeatureId } : {}),
    });
    ctl.setStatus(end);
    ctl.emit({ type: 'run.finished', status: end });
    return { end, ctl };
  } catch (e) {
    ctl.setStatus('failed');
    ctl.emit({ type: 'run.finished', status: 'failed' });
    return { end: 'failed', ctl, error: e as Error };
  } finally {
    p.signal?.removeEventListener('abort', onAbort);
    await session.close({ keepArtifacts: p.keepArtifacts ?? false });
  }
}
