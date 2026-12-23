import { appendEvent, listStaleRuns, setRunStatus, type Db } from '@air/db';
import type { GitAccessResolver, GithubApp } from '@air/github';
import type { ServerMessageBody } from '@air/shared';
import { syncCheck } from './github/triggers.ts';

export const STALE_RUN_MS = 2 * 60_000;

export interface ReaperDeps {
  db: Db;
  gh: GithubApp | null;
  gitAccess?: GitAccessResolver;
  dashboardUrl?: string;
  broadcast: (runId: string, body: ServerMessageBody) => void;
  log: { info(o: object, m?: string): void; warn(o: object, m?: string): void };
}

/**
 * §5.26 stale-run reaper: a `running`/`paused` run without a worker heartbeat for 2 minutes is marked
 * `failed` (never re-queued: UI actions are not replayed automatically), its check run is closed and
 * viewers are told. Returns the reaped run ids.
 */
export async function reapStaleRuns(d: ReaperDeps, staleMs = STALE_RUN_MS): Promise<string[]> {
  const stale = await listStaleRuns(d.db, staleMs);
  const reason = `The worker stopped responding (no heartbeat for ${Math.round(staleMs / 60_000)} min).`;
  for (const run of stale) {
    await setRunStatus(d.db, run.id, 'failed', { error: reason });
    await appendEvent(d.db, run.id, 'run.reaped', { lastHeartbeat: run.heartbeatAt }, 'system');
    d.broadcast(run.id, { type: 'run.status', status: 'failed' });
    await syncCheck(d, run.id, 'failed', reason);
    d.log.warn({ runId: run.id }, 'reaped stale run');
  }
  return stale.map((r) => r.id);
}

/** Runs the reaper every `everyMs`; returns a stop function. */
export function startReaper(d: ReaperDeps, everyMs = 30_000): () => void {
  let busy = false;
  const t = setInterval(() => {
    if (busy) return;
    busy = true;
    reapStaleRuns(d)
      .catch((e: unknown) => d.log.warn({ err: e }, 'reaper failed'))
      .finally(() => (busy = false));
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}
