import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { lookup } from 'node:dns/promises';
import { appendEvent, getRepo, getRun, listRuns, ping, quotaReason, type Db } from '@air/db';
import {
  allowedUnlessProduction,
  RunStatus,
  unsafeUrlReason,
  ViewerRole,
  type AiReviewConfig,
  type LocalCliKind,
  type OrchestratorEnv,
} from '@air/shared';
import type { CheckResult } from './connections/checks.ts';
import {
  JwtError,
  signJwt,
  verifyJwt,
  VIEWER_TOKEN_TTL_SEC,
  ViewerClaims,
  WorkerClaims,
} from '@air/shared/jwt';
import type { GithubApp } from '@air/github';
import type { Queue, Storage } from '@air/db';
import { Hub } from './hub.ts';
import { reportRoutes } from './report.ts';
import { toRunSummary } from './summary.ts';
export { toRunSummary } from './summary.ts';
import { planRoutes, publicApiRoutes } from './api.ts';
import { webhookRoutes } from './github/webhooks.ts';
import type { TriggerDeps } from './github/triggers.ts';
import type { Integrations } from './review/integrations.ts';
import { reviewRoutes } from './review/routes.ts';
import { settingsRoutes } from './review/settings.ts';
import { specsRoutes } from './specs/routes.ts';
import { tenancyRoutes } from './tenancy/routes.ts';
import { connectionRoutes } from './connections/routes.ts';
import { makeIntegrationResolver } from './connections/resolver.ts';
import { makeGitAccess } from './connections/git.ts';
import { repoRoutes } from './repos/routes.ts';

export interface AppDeps {
  env: Pick<
    OrchestratorEnv,
    | 'JWT_SECRET'
    | 'WORKER_SHARED_SECRET'
    | 'INTERNAL_API_SECRET'
    | 'DASHBOARD_URL'
    | 'LOG_LEVEL'
    | 'NODE_ENV'
    | 'PRODUCTION_URL_DENYLIST'
  > &
    Partial<
      Pick<
        OrchestratorEnv,
        | 'SECRETS_ENCRYPTION_KEY'
        | 'PLATFORM_FALLBACK_CREDENTIALS'
        | 'GITHUB_API_BASE'
        | 'SLACK_API_BASE'
        | 'CLICKUP_API_BASE'
        | 'SLACK_CLIENT_ID'
        | 'SLACK_CLIENT_SECRET'
        | 'CLICKUP_CLIENT_ID'
        | 'CLICKUP_CLIENT_SECRET'
        | 'ALLOW_PRIVATE_PREVIEW_URLS'
        | 'ALLOW_LOCAL_CLI_PROVIDERS'
        | 'MAX_ACTIVE_RUNS_PER_WORKSPACE'
        | 'MAX_RUNS_PER_DAY_PER_WORKSPACE'
      >
    >;
  db: Db;
  gh?: GithubApp | null;
  queue?: Queue | null;
  storage?: Storage | null;
  /** Requests per minute per IP on public routes (default 300). */
  rateLimitMax?: number;
  hub?: Hub;
  integrations?: Integrations;
  logger?: boolean;
  /** Tests: replaces the local CLI sign-in check (Phase 9.8). */
  checkLocalCli?: (kind: LocalCliKind) => Promise<CheckResult>;
}

/** Strips credentials from a request URL before logging. */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:token|access_token|code)=)[^&#]*/gi, '$1[redacted]');
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function buildApp(deps: AppDeps): Promise<{ app: FastifyInstance; hub: Hub }> {
  const { env, db } = deps;
  const app = Fastify({
    logger:
      deps.logger === false
        ? false
        : {
            level: env.LOG_LEVEL,
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.query.token'],
            serializers: {
              // WebSocket URLs carry short-lived JWTs in `?token=`: never write them to logs (§5.25).
              req: (req: { method: string; url: string; hostname?: string; ip?: string }) => ({
                method: req.method,
                url: redactUrl(req.url),
                host: req.hostname,
                remoteAddress: req.ip,
              }),
            },
          },
  });
  const hub =
    deps.hub ??
    new Hub({
      log: app.log,
      onCommand: (runId, actor, msg) => {
        const type = msg.type === 'control' ? `control.${msg.cmd}` : msg.type;
        appendEvent(db, runId, type, msg, actor).catch((e: unknown) =>
          app.log.warn({ err: e }, 'could not persist command'),
        );
      },
    });

  await app.register(cors, { origin: [env.DASHBOARD_URL], credentials: true });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  // §5.25: per-IP limits for the public surface. /internal is server-to-server behind a shared secret,
  // WebSockets are long-lived, probes must never be throttled.
  await app.register(rateLimit, {
    global: true,
    max: deps.rateLimitMax ?? (env.NODE_ENV === 'test' ? 10_000 : 300),
    timeWindow: '1 minute',
    allowList: (req) => /^\/(internal|ws|health|healthz|readyz)(\/|$|\?)/.test(req.url),
  });

  // §5.26 probes: liveness never touches dependencies; readiness checks Postgres.
  app.get('/health', async () => ({ ok: true, uptime: process.uptime() }));
  app.get('/healthz', async () => ({ ok: true, uptime: process.uptime() }));
  app.get('/readyz', async (_req, reply) => {
    const dbOk = await ping(db);
    return reply.code(dbOk ? 200 : 503).send({ ok: dbOk, db: dbOk, queue: !!deps.queue });
  });

  const allowLocalCli = allowedUnlessProduction(env.ALLOW_LOCAL_CLI_PROVIDERS, env.NODE_ENV);
  const gitAccess = makeGitAccess({
    db,
    gh: deps.gh ?? null,
    secretsKey: env.SECRETS_ENCRYPTION_KEY,
    apiBase: env.GITHUB_API_BASE,
    allowLocalCli,
  });
  const triggers: TriggerDeps = {
    db,
    gh: deps.gh ?? null,
    gitAccess,
    queue: deps.queue ?? null,
    dashboardUrl: env.DASHBOARD_URL,
    denylist: env.PRODUCTION_URL_DENYLIST,
    log: app.log,
    quota: (workspaceId) =>
      quotaReason(db, workspaceId, {
        maxActive: env.MAX_ACTIVE_RUNS_PER_WORKSPACE ?? 3,
        maxPerDay: env.MAX_RUNS_PER_DAY_PER_WORKSPACE ?? 50,
      }),
  };
  const allowPrivatePreviews = allowedUnlessProduction(env.ALLOW_PRIVATE_PREVIEW_URLS, env.NODE_ENV);
  // Own encapsulation context: the raw-body JSON parser only applies to the webhook route.
  await app.register(async (scope) => webhookRoutes(scope, triggers));
  await app.register(async (scope) => publicApiRoutes(scope, triggers));

  // ── WebSockets ───────────────────────────────────────────────────────────
  const Params = z.object({ runId: z.uuid() });
  const Query = z.object({ token: z.string().min(1) });

  app.get('/ws/runs/:runId', { websocket: true }, (socket, req) => {
    const p = Params.safeParse(req.params);
    const q = Query.safeParse(req.query);
    if (!p.success || !q.success) return socket.close(4400, 'bad request');
    let claims: ViewerClaims;
    try {
      claims = verifyJwt(q.data.token, env.JWT_SECRET, ViewerClaims);
    } catch (e) {
      return socket.close(4401, e instanceof JwtError ? e.message : 'unauthorized');
    }
    if (claims.runId !== p.data.runId) return socket.close(4403, 'token is for another run');
    const h = hub.attachViewer(p.data.runId, { socket, login: claims.sub, role: claims.role });
    socket.on('message', (data, isBinary) => h.message(toBytesOrText(data, isBinary), isBinary));
    socket.on('close', h.close);
  });

  app.get('/ws/worker/:runId', { websocket: true }, (socket, req) => {
    const p = Params.safeParse(req.params);
    const q = Query.safeParse(req.query);
    if (!p.success || !q.success) return socket.close(4400, 'bad request');
    try {
      const c = verifyJwt(q.data.token, env.WORKER_SHARED_SECRET, WorkerClaims);
      if (c.runId !== p.data.runId) return socket.close(4403, 'token is for another run');
    } catch (e) {
      return socket.close(4401, e instanceof JwtError ? e.message : 'unauthorized');
    }
    const h = hub.attachWorker(p.data.runId, socket);
    socket.on('message', (data, isBinary) => h.message(toBytesOrText(data, isBinary), isBinary));
    socket.on('close', h.close);
  });

  // ── Internal API (dashboard server → orchestrator) ───────────────────────
  app.register(
    async (internal) => {
      internal.addHook('onRequest', async (req: FastifyRequest, reply) => {
        const auth = req.headers.authorization ?? '';
        if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), env.INTERNAL_API_SECRET)) {
          return reply.code(401).send({ error: 'unauthorized' });
        }
      });

      const TokenBody = z.object({ runId: z.uuid(), login: z.string().min(1).max(100), role: ViewerRole });
      internal.post('/viewer-token', async (req, reply) => {
        const b = TokenBody.safeParse(req.body);
        if (!b.success) return reply.code(400).send({ error: 'invalid body' });
        const run = await getRun(db, b.data.runId);
        if (!run) return reply.code(404).send({ error: 'run not found' });
        const token = signJwt(
          { kind: 'viewer', sub: b.data.login, runId: run.id, role: b.data.role },
          env.JWT_SECRET,
          VIEWER_TOKEN_TTL_SEC,
        );
        return { token, expiresAt: Date.now() + VIEWER_TOKEN_TTL_SEC * 1000 };
      });

      const ListQuery = z.object({
        status: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      });
      internal.get('/runs', async (req, reply) => {
        const q = ListQuery.safeParse(req.query);
        if (!q.success) return reply.code(400).send({ error: 'invalid query' });
        const statuses = q.data.status ? z.array(RunStatus).safeParse(q.data.status.split(',')) : null;
        if (statuses && !statuses.success) return reply.code(400).send({ error: 'invalid status' });
        const rows = await listRuns(db, {
          limit: q.data.limit,
          ...(statuses?.data ? { status: statuses.data } : {}),
        });
        return rows.map(({ run, repo }) => ({ ...toRunSummary(run, repo), live: hub.stats(run.id) }));
      });

      internal.get('/runs/:runId', async (req, reply) => {
        const p = Params.safeParse(req.params);
        if (!p.success) return reply.code(400).send({ error: 'invalid id' });
        const run = await getRun(db, p.data.runId);
        const repo = run && (await getRepo(db, run.repoId));
        if (!run || !repo) return reply.code(404).send({ error: 'run not found' });
        return {
          run: toRunSummary(run, repo),
          meta: run.meta,
          review: (run.config as AiReviewConfig).review,
          error: run.error,
          live: hub.stats(run.id),
          snapshot: hub.snapshot(run.id),
        };
      });

      planRoutes(internal, triggers);
      reportRoutes(internal, {
        db,
        storage: deps.storage ?? null,
        gh: deps.gh ?? null,
        gitAccess,
        dashboardUrl: env.DASHBOARD_URL,
        log: app.log,
      });
      const integrations = deps.integrations ?? { slack: null, clickup: null };
      const bases = {
        githubApiBase: env.GITHUB_API_BASE ?? 'https://api.github.com',
        slackApiBase: env.SLACK_API_BASE ?? 'https://slack.com/api',
        clickupApiBase: env.CLICKUP_API_BASE ?? 'https://api.clickup.com/api/v2',
      };
      const platformFallback = env.PLATFORM_FALLBACK_CREDENTIALS === true;
      const resolveIntegrations = makeIntegrationResolver({
        db,
        secretsKey: env.SECRETS_ENCRYPTION_KEY,
        fallback: integrations,
        platformFallback,
        slackApiBase: bases.slackApiBase,
        clickupApiBase: bases.clickupApiBase,
      });
      reviewRoutes(internal, {
        db,
        storage: deps.storage ?? null,
        queue: deps.queue ?? null,
        gh: deps.gh ?? null,
        integrations,
        resolveIntegrations,
        gitAccess,
        githubAvailable: !!deps.gh,
        dashboardUrl: env.DASHBOARD_URL,
        broadcast: (runId, body) => hub.toViewers(runId, body),
        log: app.log,
      });
      settingsRoutes(internal, {
        db,
        integrations,
        resolveIntegrations,
        githubAvailable: !!deps.gh,
        secretsKey: env.SECRETS_ENCRYPTION_KEY,
        log: app.log,
      });
      specsRoutes(internal, { db, queue: deps.queue ?? null });
      tenancyRoutes(internal, { db, liveStats: (id) => hub.stats(id) });
      repoRoutes(internal, {
        db,
        gh: deps.gh ?? null,
        gitAccess,
        secretsKey: env.SECRETS_ENCRYPTION_KEY,
        githubApiBase: env.GITHUB_API_BASE,
        platformFallback,
        allowLocalCli,
        triggers,
        // Phase 9.6 SSRF guard: previews must resolve to public addresses (unless explicitly allowed).
        ...(allowPrivatePreviews
          ? {}
          : {
              checkPreviewUrl: (url: string) =>
                unsafeUrlReason(url, async (h) => (await lookup(h, { all: true })).map((a) => a.address)),
            }),
      });
      connectionRoutes(internal, {
        db,
        secretsKey: env.SECRETS_ENCRYPTION_KEY,
        bases,
        platformFallback,
        localCli: allowLocalCli,
        ...(deps.checkLocalCli ? { checkLocal: deps.checkLocalCli } : {}),
        oauth: {
          slackClientId: env.SLACK_CLIENT_ID,
          slackClientSecret: env.SLACK_CLIENT_SECRET,
          clickupClientId: env.CLICKUP_CLIENT_ID,
          clickupClientSecret: env.CLICKUP_CLIENT_SECRET,
          slackApiBase: bases.slackApiBase,
          clickupApiBase: bases.clickupApiBase,
        },
      });
    },
    { prefix: '/internal' },
  );

  app.addHook('onClose', async () => hub.closeAll());
  return { app, hub };
}

function toBytesOrText(data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): string | Uint8Array {
  const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
  return isBinary ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : buf.toString('utf8');
}
