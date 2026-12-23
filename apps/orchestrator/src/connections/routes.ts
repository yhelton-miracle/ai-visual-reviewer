// Phase 9.2: workspace connections (bring your own credentials). Values are write-only: the dashboard gets
// a hint (last 4 characters) and check results, never the secret.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  audit,
  decryptConnection,
  deleteConnection,
  getConnection,
  getRepo,
  listConnections,
  markConnectionChecked,
  requireRole,
  setPrimaryAi,
  toConnectionView,
  updateConnectionMeta,
  upsertConnection,
  type Db,
} from '@air/db';
import {
  CONNECTION_KINDS,
  ConnectionKind,
  isAiKind,
  isLocalCliKind,
  secretLooksValid,
  type LocalCliKind,
} from '@air/shared';
import { actor, guard } from '../tenancy/routes.ts';
import { checkConnection, type CheckBases, type CheckResult } from './checks.ts';
import { checkLocalCli } from './local-cli.ts';
import { exchangeOAuthCode, OAuthProvider, oauthClients, type OAuthEnv } from './oauth.ts';

export interface ConnectionRouteDeps {
  db: Db;
  secretsKey: string | undefined;
  bases: CheckBases;
  oauth: OAuthEnv;
  platformFallback: boolean;
  /** Phase 9.8: CLI-account connections (claude_cli, codex_cli, gh_cli) are allowed on this server. */
  localCli?: boolean;
  /** Tests: replaces the CLI sign-in check. */
  checkLocal?: (kind: LocalCliKind) => Promise<CheckResult>;
}

/** Stored in place of a secret for CLI-account connections (nothing secret is kept). */
const LOCAL_PLACEHOLDER = 'local-cli-account';

const Ws = z.object({ workspaceId: z.uuid() });
const WsConn = Ws.extend({ connectionId: z.uuid() });
const Model = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w.:/@-]+$/);

export function connectionRoutes(internal: FastifyInstance, d: ConnectionRouteDeps) {
  const { db } = d;
  const noKey = { error: 'SECRETS_ENCRYPTION_KEY is not configured on the orchestrator' };

  /** Checks a repo belongs to the workspace (a repo-level override). */
  async function repoInWorkspace(workspaceId: string, repoId: string | null | undefined) {
    if (!repoId) return true;
    const r = await getRepo(db, repoId);
    return r?.workspaceId === workspaceId;
  }

  internal.get('/workspaces/:workspaceId/connections', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = Ws.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'viewer');
      return {
        connections: (await listConnections(db, p.data.workspaceId)).map(toConnectionView),
        kinds: CONNECTION_KINDS.filter((k) => !k.local || d.localCli),
        localCli: !!d.localCli,
        oauth: oauthClients(d.oauth),
        platformFallback: d.platformFallback,
        encryption: !!d.secretsKey,
      };
    });
  });

  const Save = z.object({
    kind: ConnectionKind,
    repoId: z.uuid().nullish(),
    label: z.string().trim().max(80).optional(),
    // Optional only for CLI-account kinds (checked below).
    secret: z.string().trim().min(1).max(4096).optional(),
    meta: z
      .object({
        plannerModel: Model.optional(),
        executorModel: Model.optional(),
        primary: z.boolean().optional(),
      })
      .optional(),
  });
  internal.put('/workspaces/:workspaceId/connections', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = Ws.safeParse(req.params);
    const b = Save.safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    if (!d.secretsKey) return reply.code(503).send(noKey);
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      if (!CONNECTION_KINDS.find((k) => k.kind === b.data.kind)?.available)
        return reply.code(400).send({ error: `${b.data.kind} is not supported yet` });
      const local = isLocalCliKind(b.data.kind);
      if (local && !d.localCli)
        return reply.code(403).send({
          error: 'Local CLI accounts are disabled on this server (ALLOW_LOCAL_CLI_PROVIDERS).',
        });
      const secret = local ? LOCAL_PLACEHOLDER : b.data.secret;
      if (!secret) return reply.code(400).send({ error: 'A token is required.' });
      const shape = secretLooksValid(b.data.kind, secret);
      if (shape) return reply.code(400).send({ error: shape });
      if (!(await repoInWorkspace(p.data.workspaceId, b.data.repoId)))
        return reply.code(404).send({ error: 'Repository not found in this workspace' });
      // Verify before saving, so a typo never replaces a working credential.
      const check = isLocalCliKind(b.data.kind)
        ? await (d.checkLocal ?? checkLocalCli)(b.data.kind)
        : await checkConnection(b.data.kind, secret, d.bases);
      if (!check.ok) return reply.code(422).send({ error: check.detail });
      const row = await upsertConnection(db, d.secretsKey!, {
        workspaceId: p.data.workspaceId,
        repoId: b.data.repoId ?? null,
        kind: b.data.kind,
        label: b.data.label ?? check.account ?? '',
        secret,
        ...(local ? { method: 'local' } : {}),
        meta: {
          ...(b.data.meta ?? {}),
          ...(check.models ? { models: check.models } : {}),
          ...(check.account ? { account: check.account } : {}),
        },
        createdBy: u.id,
      });
      const checked = await markConnectionChecked(db, row.id, true, null);
      if (isAiKind(row.kind) && !row.repoId) {
        const all = (await listConnections(db, p.data.workspaceId)).filter(
          (c) => isAiKind(c.kind) && !c.repoId,
        );
        if (b.data.meta?.primary || !all.some((c) => c.meta.primary === true))
          await setPrimaryAi(db, p.data.workspaceId, row.id);
      }
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'connection.save',
        target: row.kind,
        detail: { repoId: row.repoId },
      });
      return { connection: toConnectionView((await getConnection(db, row.id)) ?? checked ?? row), check };
    });
  });

  internal.post('/workspaces/:workspaceId/connections/:connectionId/test', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsConn.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    if (!d.secretsKey) return reply.code(503).send(noKey);
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'member');
      const row = await getConnection(db, p.data.connectionId);
      if (!row || row.workspaceId !== p.data.workspaceId)
        return reply.code(404).send({ error: 'connection not found' });
      const check = isLocalCliKind(row.kind)
        ? await (d.checkLocal ?? checkLocalCli)(row.kind)
        : await checkConnection(row.kind, decryptConnection(row, d.secretsKey!), d.bases);
      const next = await markConnectionChecked(
        db,
        row.id,
        check.ok,
        check.ok ? null : check.detail,
        check.models ? { models: check.models } : undefined,
      );
      return { connection: toConnectionView(next ?? row), check };
    });
  });

  const Patch = z.object({
    label: z.string().trim().max(80).optional(),
    plannerModel: Model.nullable().optional(),
    executorModel: Model.nullable().optional(),
    primary: z.literal(true).optional(),
  });
  internal.patch('/workspaces/:workspaceId/connections/:connectionId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsConn.safeParse(req.params);
    const b = Patch.safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const row = await getConnection(db, p.data.connectionId);
      if (!row || row.workspaceId !== p.data.workspaceId)
        return reply.code(404).send({ error: 'connection not found' });
      const { primary, label, ...models } = b.data;
      if (primary && isAiKind(row.kind) && !row.repoId) await setPrimaryAi(db, p.data.workspaceId, row.id);
      const metaPatch = Object.fromEntries(Object.entries(models).map(([k, v]) => [k, v ?? undefined]));
      const next = await updateConnectionMeta(db, row.id, metaPatch, label);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'connection.update',
        target: row.kind,
        detail: b.data,
      });
      return { connection: toConnectionView(next ?? row) };
    });
  });

  internal.delete('/workspaces/:workspaceId/connections/:connectionId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsConn.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const row = await getConnection(db, p.data.connectionId);
      if (!row || row.workspaceId !== p.data.workspaceId)
        return reply.code(404).send({ error: 'connection not found' });
      await deleteConnection(db, p.data.workspaceId, row.id);
      if (isAiKind(row.kind) && row.meta.primary === true) {
        const next = (await listConnections(db, p.data.workspaceId)).find(
          (c) => isAiKind(c.kind) && !c.repoId,
        );
        if (next) await setPrimaryAi(db, p.data.workspaceId, next.id);
      }
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'connection.delete',
        target: row.kind,
        detail: { repoId: row.repoId },
      });
      return { ok: true };
    });
  });

  // ── OAuth: the dashboard runs the browser redirect, the orchestrator holds client secrets and exchanges the code.
  const Exchange = z.object({
    workspaceId: z.uuid(),
    repoId: z.uuid().nullish(),
    code: z.string().min(1).max(2000),
    redirectUri: z.url(),
    codeVerifier: z.string().min(43).max(128).optional(),
  });
  internal.post('/oauth/:provider/exchange', async (req, reply) => {
    const u = await actor(db, req, reply);
    const prov = OAuthProvider.safeParse((req.params as { provider?: string }).provider);
    const b = Exchange.safeParse(req.body);
    if (!u) return reply;
    if (!prov.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    if (!d.secretsKey) return reply.code(503).send(noKey);
    return guard(reply, async () => {
      await requireRole(db, b.data.workspaceId, u.id, 'admin');
      if (!(await repoInWorkspace(b.data.workspaceId, b.data.repoId)))
        return reply.code(404).send({ error: 'Repository not found in this workspace' });
      let token: { secret: string; account?: string };
      try {
        token = await exchangeOAuthCode(prov.data, b.data, d.oauth);
      } catch (e) {
        return reply.code(502).send({ error: e instanceof Error ? e.message : String(e) });
      }
      const check = await checkConnection(prov.data, token.secret, d.bases);
      const row = await upsertConnection(db, d.secretsKey!, {
        workspaceId: b.data.workspaceId,
        repoId: b.data.repoId ?? null,
        kind: prov.data,
        method: 'oauth',
        label: token.account ?? check.account ?? '',
        secret: token.secret,
        meta: {
          ...(check.models ? { models: check.models } : {}),
          ...(check.account ? { account: check.account } : {}),
        },
        createdBy: u.id,
      });
      await markConnectionChecked(db, row.id, check.ok, check.ok ? null : check.detail);
      if (isAiKind(row.kind) && !row.repoId) {
        const all = (await listConnections(db, b.data.workspaceId)).filter(
          (c) => isAiKind(c.kind) && !c.repoId,
        );
        if (!all.some((c) => c.meta.primary === true)) await setPrimaryAi(db, b.data.workspaceId, row.id);
      }
      await audit(db, {
        workspaceId: b.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'connection.oauth',
        target: row.kind,
      });
      return { connection: toConnectionView((await getConnection(db, row.id)) ?? row), check };
    });
  });
}
