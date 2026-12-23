import { PgBoss } from 'pg-boss';
import { JOB_NAMES } from '@air/shared';

export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

export interface Queue {
  boss: PgBoss;
  send(
    name: JobName,
    data: object,
    opts?: { singletonKey?: string; retryLimit?: number; retryDelay?: number; retryBackoff?: boolean },
  ): Promise<string | null>;
  /** One job at a time per worker process (a run owns a browser). */
  work(name: JobName, handler: (data: unknown, signal: AbortSignal) => Promise<void>): Promise<string>;
  stop(): Promise<void>;
}

/**
 * A guided review waits on a human between features, so execute_run may stay active for hours; pg-boss'
 * 15-minute default would expire it mid-review. 24 h is the ceiling without transactional workers.
 */
const QUEUE_OPTIONS: Record<JobName, { expireInSeconds: number }> = {
  plan_run: { expireInSeconds: 30 * 60 },
  execute_run: { expireInSeconds: 24 * 3600 },
  generate_specs: { expireInSeconds: 60 * 60 },
  deliver_submission: { expireInSeconds: 10 * 60 },
};

/** Starts pg-boss (its own `pgboss` schema) and makes sure every queue exists. */
export async function startQueue(databaseUrl: string, onError?: (e: Error) => void): Promise<Queue> {
  const boss = new PgBoss(databaseUrl);
  boss.on('error', (e: Error) => onError?.(e));
  await boss.start();
  for (const name of Object.values(JOB_NAMES)) {
    const opts = QUEUE_OPTIONS[name];
    await boss.createQueue(name, opts).catch(() => boss.updateQueue(name, opts).catch(() => undefined));
  }
  return {
    boss,
    send: (name, data, opts = {}) =>
      boss.send(name, data, {
        retryLimit: opts.retryLimit ?? 0,
        ...(opts.retryDelay ? { retryDelay: opts.retryDelay } : {}),
        ...(opts.retryBackoff ? { retryBackoff: true, retryDelayMax: 600 } : {}),
        ...(opts.singletonKey ? { singletonKey: opts.singletonKey } : {}),
      }),
    work: (name, handler) =>
      boss.work<{ runId?: string; submissionId?: string }>(
        name,
        { batchSize: 1, localConcurrency: 1 },
        async (jobs) => {
          for (const job of jobs) await handler(job.data, job.signal);
        },
      ),
    stop: () => boss.stop({ graceful: true, timeout: 10_000 }),
  };
}
