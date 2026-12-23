import {
  getDelivery,
  getSubmission,
  listDeliveries,
  toDeliveryView,
  updateDelivery,
  type Db,
  type DeliveryRow,
} from '@air/db';
import type { GitAccessResolver, GithubApp } from '@air/github';
import { accessFor } from '../../connections/access.ts';
import { ReviewReport, type ServerMessageBody } from '@air/shared';
import { IntegrationError } from '../http.ts';
import type { Integrations } from '../integrations.ts';
import type { IntegrationResolver } from '../../connections/resolver.ts';
import { loadRun } from '../model.ts';
import { deliverClickup } from './clickup.ts';
import { deliverGithub } from './github.ts';
import { deliverSlack } from './slack.ts';

export const MAX_DELIVERY_ATTEMPTS = 5;

export interface DeliverDeps {
  db: Db;
  gh: GithubApp | null;
  gitAccess?: GitAccessResolver;
  integrations: Integrations;
  resolveIntegrations?: IntegrationResolver;
  broadcast: (runId: string, body: ServerMessageBody) => void;
  log: { warn(o: object, m?: string): void };
}

/** Feature ids mapped to a ClickUp task are stored in targetRef as `taskId|f1,f2` (empty = all features). */
export const clickupRef = (taskId: string, featureIds: string[]) =>
  featureIds.length ? `${taskId}|${featureIds.join(',')}` : taskId;
const parseClickupRef = (ref: string) => {
  const [taskId = ref, ids = ''] = ref.split('|');
  return { taskId, featureIds: ids ? ids.split(',') : [] };
};

/**
 * Delivers one row (job `deliver_submission`). Idempotent by delivery id: a row that is already `sent`
 * or `skipped` is left alone. Retryable failures throw so pg-boss retries with backoff, up to 5 attempts.
 */
export async function deliverOne(d: DeliverDeps, deliveryId: string): Promise<DeliveryRow | undefined> {
  const row = await getDelivery(d.db, deliveryId);
  if (!row || row.status === 'sent' || row.status === 'skipped') return row;
  const sub = await getSubmission(d.db, row.submissionId);
  const loaded = sub && (await loadRun(d.db, sub.runId));
  if (!sub || !loaded) return row;
  const runId = sub.runId;
  const emit = (r: DeliveryRow | undefined) => {
    if (r)
      d.broadcast(runId, {
        type: 'delivery.updated',
        submissionId: r.submissionId,
        delivery: toDeliveryView(r),
      });
    return r;
  };
  if (row.target === 'github' && loaded.run.meta.quiet)
    return emit(
      await updateDelivery(d.db, row.id, {
        status: 'skipped',
        lastError: 'Not posted: this run was started with “Report to GitHub” off.',
      }),
    );
  const attempts = row.attempts + 1;
  emit(await updateDelivery(d.db, row.id, { attempts, status: 'pending', lastError: null }));

  const integrations = d.resolveIntegrations ? await d.resolveIntegrations(loaded.repo) : d.integrations;
  const report = ReviewReport.parse(sub.payload);
  const input = {
    report,
    run: loaded.run,
    repo: loaded.repo,
    cfg: loaded.cfg,
    targetRef: row.targetRef,
    previous: { externalId: row.externalId, externalData: row.externalData },
  };
  try {
    const res =
      row.target === 'github'
        ? await deliverGithub(await accessFor(d, loaded.repo).catch(() => null), input)
        : row.target === 'slack'
          ? await deliverSlack(integrations.slack, input, async (externalData) => {
              await updateDelivery(d.db, row.id, { externalData });
            })
          : await deliverClickup(integrations.clickup, {
              ...input,
              ...parseClickupRef(row.targetRef),
              targetRef: parseClickupRef(row.targetRef).taskId,
            });
    return emit(await updateDelivery(d.db, row.id, { status: 'sent', ...res, lastError: null }));
  } catch (e) {
    const err =
      e instanceof IntegrationError
        ? e
        : new IntegrationError(e instanceof Error ? e.message : String(e), true);
    d.log.warn({ deliveryId, target: row.target, err: err.message }, 'delivery failed');
    const final = !err.retryable || attempts >= MAX_DELIVERY_ATTEMPTS;
    emit(
      await updateDelivery(d.db, row.id, { status: final ? 'failed' : 'pending', lastError: err.message }),
    );
    if (!final) throw err;
    return getDelivery(d.db, row.id);
  }
}

/** Delivers every pending row of a submission inline (tests and the no-queue dev fallback). */
export async function deliverAll(d: DeliverDeps, submissionId: string) {
  for (const r of await listDeliveries(d.db, submissionId)) {
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      try {
        await deliverOne(d, r.id);
        break;
      } catch {
        /* retryable: try again */
      }
    }
  }
}
