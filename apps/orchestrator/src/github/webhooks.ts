import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getRepoByName, recordWebhookDelivery, updateRepo, upsertRepo } from '@air/db';
import { RERUN_ACTION } from '@air/github';
import { onDeploymentStatus, rerunFromCheck, triggerForCommit, type TriggerDeps } from './triggers.ts';

// Only the fields we read; everything else in GitHub's payloads passes through untouched.
const RepoPayload = z.object({
  name: z.string(),
  owner: z.object({ login: z.string() }),
});
const Installation = z.object({ id: z.number() }).optional();

const Push = z.object({
  ref: z.string(),
  after: z.string(),
  deleted: z.boolean().optional(),
  repository: RepoPayload,
  installation: Installation,
  commits: z.array(z.object({ message: z.string() })).default([]),
});
const PullRequest = z.object({
  action: z.string(),
  repository: RepoPayload,
  installation: Installation,
  pull_request: z.object({
    number: z.number(),
    title: z.string(),
    body: z.string().nullable(),
    head: z.object({ ref: z.string(), sha: z.string() }),
    base: z.object({ sha: z.string() }),
  }),
});
const DeploymentStatus = z.object({
  repository: RepoPayload,
  installation: Installation,
  deployment_status: z.object({
    state: z.string(),
    environment_url: z.string().nullish(),
    target_url: z.string().nullish(),
    environment: z.string().optional(),
  }),
  deployment: z.object({ sha: z.string(), environment: z.string() }),
});
const CheckRun = z.object({
  action: z.string(),
  repository: RepoPayload,
  installation: Installation,
  requested_action: z.object({ identifier: z.string() }).optional(),
  check_run: z.object({ head_sha: z.string() }),
});
const InstallationEvent = z.object({
  action: z.string(),
  installation: z.object({ id: z.number() }),
  repositories: z.array(z.object({ full_name: z.string() })).optional(),
  repositories_added: z.array(z.object({ full_name: z.string() })).optional(),
  repositories_removed: z.array(z.object({ full_name: z.string() })).optional(),
});

const ref = (r: z.infer<typeof RepoPayload>, inst: { id: number } | undefined) => ({
  owner: r.owner.login,
  name: r.name,
  installationId: inst?.id ?? null,
});

/**
 * `POST /webhooks/github` (§5.14). Body is verified against the raw bytes, deliveries are deduped,
 * handlers run after the 202 so GitHub's 10 s timeout never bites.
 */
export async function webhookRoutes(app: FastifyInstance, d: TriggerDeps) {
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string', bodyLimit: 25 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  app.post('/webhooks/github', async (req, reply) => {
    if (!d.gh) return reply.code(503).send({ error: 'GitHub App is not configured' });
    const raw = typeof req.body === 'string' ? req.body : '';
    const sig = req.headers['x-hub-signature-256'];
    if (!(await d.gh.verify(raw, typeof sig === 'string' ? sig : undefined))) {
      return reply.code(401).send({ error: 'bad signature' });
    }
    const event = String(req.headers['x-github-event'] ?? '');
    const delivery = String(req.headers['x-github-delivery'] ?? '');
    if (!delivery) return reply.code(400).send({ error: 'missing delivery id' });
    if (!(await recordWebhookDelivery(d.db, delivery, event)))
      return reply.code(200).send({ duplicate: true });

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return reply.code(400).send({ error: 'invalid JSON' });
    }
    const work = handle(d, event, payload).catch((e: unknown) =>
      d.log.warn({ err: e, event, delivery }, 'webhook handler failed'),
    );
    pending.add(work);
    void work.finally(() => pending.delete(work));
    return reply.code(202).send({ accepted: true });
  });

  app.addHook('onClose', async () => {
    await Promise.allSettled([...pending]);
  });
}

const pending = new Set<Promise<unknown>>();

/** Waits for in-flight webhook handlers (tests). */
export async function drainWebhooks() {
  await Promise.allSettled([...pending]);
}

async function handle(d: TriggerDeps, event: string, payload: unknown): Promise<void> {
  switch (event) {
    case 'push': {
      const p = Push.parse(payload);
      if (p.deleted || !p.ref.startsWith('refs/heads/') || /^0+$/.test(p.after)) return;
      await triggerForCommit(d, ref(p.repository, p.installation), {
        branch: p.ref.slice('refs/heads/'.length),
        headSha: p.after,
        commitMessages: p.commits.map((c) => c.message).slice(-20),
      });
      return;
    }
    case 'pull_request': {
      const p = PullRequest.parse(payload);
      if (!['opened', 'synchronize', 'reopened'].includes(p.action)) return;
      const pr = p.pull_request;
      await triggerForCommit(d, ref(p.repository, p.installation), {
        branch: pr.head.ref,
        headSha: pr.head.sha,
        prNumber: pr.number,
        baseSha: pr.base.sha,
        prTitle: pr.title,
        prBody: pr.body ?? '',
      });
      return;
    }
    case 'deployment_status': {
      const p = DeploymentStatus.parse(payload);
      await onDeploymentStatus(d, ref(p.repository, p.installation), {
        state: p.deployment_status.state,
        environment: p.deployment_status.environment ?? p.deployment.environment,
        sha: p.deployment.sha,
        environmentUrl: p.deployment_status.environment_url ?? null,
        targetUrl: p.deployment_status.target_url ?? null,
      });
      return;
    }
    case 'check_run': {
      const p = CheckRun.parse(payload);
      if (p.action !== 'requested_action' || p.requested_action?.identifier !== RERUN_ACTION) return;
      await rerunFromCheck(d, ref(p.repository, p.installation), p.check_run.head_sha);
      return;
    }
    case 'installation':
    case 'installation_repositories': {
      const p = InstallationEvent.parse(payload);
      const added = [...(p.repositories ?? []), ...(p.repositories_added ?? [])];
      const removed = p.action === 'deleted' ? (p.repositories ?? []) : (p.repositories_removed ?? []);
      for (const r of added) {
        if (p.action === 'deleted') break;
        const [owner, name] = r.full_name.split('/');
        if (owner && name) await upsertRepo(d.db, { owner, name, installationId: p.installation.id });
      }
      for (const r of removed) {
        const [owner, name] = r.full_name.split('/');
        if (!owner || !name) continue;
        const row = await getRepoByName(d.db, owner, name);
        if (row) await updateRepo(d.db, row.id, { installationId: null });
      }
      return;
    }
    default:
      return;
  }
}
