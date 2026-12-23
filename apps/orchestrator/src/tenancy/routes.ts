// Phase 9.1: identity, workspaces, members, invites, audit and scoped run pages.
// Internal API: the dashboard server authenticates the human and passes their user id in `x-user-id`.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  acceptInvite,
  audit,
  createInvite,
  createWorkspace,
  deleteWorkspace,
  getRepo,
  getRun,
  getUser,
  getWorkspace,
  inviteInfo,
  listAudit,
  listMembers,
  listPendingInvites,
  listRunsPage,
  listWorkspacesForUser,
  accountDeletionPlan,
  deleteAccount,
  membershipRole,
  removeMember,
  renameWorkspace,
  requireRole,
  revokeInvite,
  setMemberRole,
  TenancyError,
  upsertUser,
  type Db,
  type UserRow,
} from '@air/db';
import { viewerRoleFor, WorkspaceRole, type RunStatus } from '@air/shared';
import { toRunSummary } from '../summary.ts';

export const STATUS_GROUPS: Record<string, RunStatus[]> = {
  active: ['pending_preview', 'planning', 'awaiting_plan_approval', 'queued', 'running', 'paused'],
  review: ['awaiting_review'],
  done: ['completed'],
  failed: ['failed', 'aborted'],
};

const Uuid = z.uuid();

/** Resolves the acting user from `x-user-id`; replies 401 and returns null when missing/unknown. */
export async function actor(db: Db, req: FastifyRequest, reply: FastifyReply): Promise<UserRow | null> {
  const id = Uuid.safeParse(req.headers['x-user-id']);
  const user = id.success ? await getUser(db, id.data) : undefined;
  if (!user) {
    await reply.code(401).send({ error: 'unknown user' });
    return null;
  }
  return user;
}

export async function guard<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TenancyError) return reply.code(e.status).send({ error: e.message });
    throw e;
  }
}

const publicUser = (u: UserRow) => ({ id: u.id, login: u.login, name: u.name, avatarUrl: u.avatarUrl });

export function tenancyRoutes(
  internal: FastifyInstance,
  d: { db: Db; liveStats?: (runId: string) => unknown },
) {
  const { db } = d;
  const WsParams = z.object({ workspaceId: z.uuid() });

  internal.post('/users/upsert', async (req, reply) => {
    const b = z
      .object({
        provider: z.string().min(1).max(40),
        providerAccountId: z.string().min(1).max(100),
        login: z.string().min(1).max(100),
        name: z.string().max(200).nullish(),
        avatarUrl: z.url().max(500).nullish(),
        email: z.email().max(320).nullish(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid body' });
    const { user, created } = await upsertUser(db, b.data);
    if (created)
      await audit(db, { workspaceId: null, actorId: user.id, actorLogin: user.login, action: 'user.signup' });
    return { user: publicUser(user), created, workspaces: await listWorkspacesForUser(db, user.id) };
  });

  internal.get('/me', async (req, reply) => {
    const u = await actor(db, req, reply);
    if (!u) return reply;
    return { user: { ...publicUser(u), email: u.email }, workspaces: await listWorkspacesForUser(db, u.id) };
  });

  // Phase 9.6: what deleting the account would do, then the deletion itself (typed login as confirmation).
  internal.get('/me/deletion', async (req, reply) => {
    const u = await actor(db, req, reply);
    if (!u) return reply;
    return accountDeletionPlan(db, u.id);
  });

  internal.delete('/me', async (req, reply) => {
    const u = await actor(db, req, reply);
    if (!u) return reply;
    const b = z.object({ confirm: z.string() }).safeParse(req.body);
    if (!b.success || b.data.confirm !== u.login)
      return reply.code(400).send({ error: 'Type your login to confirm.' });
    return guard(reply, async () => {
      const before = await accountDeletionPlan(db, u.id);
      // Leave a trace in shared workspaces (the actor id is nulled when the user row goes; the login stays).
      for (const w of before.leaves)
        await audit(db, {
          workspaceId: w.id,
          actorId: u.id,
          actorLogin: u.login,
          action: 'member.account_deleted',
          target: u.login,
        });
      const plan = await deleteAccount(db, u.id);
      req.log.info({ deletedWorkspaces: plan.deletes.length }, 'account deleted');
      return { ok: true, deletedWorkspaces: plan.deletes.length, leftWorkspaces: plan.leaves.length };
    });
  });

  internal.post('/workspaces', async (req, reply) => {
    const u = await actor(db, req, reply);
    if (!u) return reply;
    const b = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid body' });
    const ws = await createWorkspace(db, b.data.name, u.id);
    await audit(db, {
      workspaceId: ws.id,
      actorId: u.id,
      actorLogin: u.login,
      action: 'workspace.create',
      target: ws.name,
    });
    return { id: ws.id, name: ws.name, slug: ws.slug, personal: ws.personal, role: 'owner' as const };
  });

  internal.get('/workspaces/:workspaceId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      const role = await requireRole(db, p.data.workspaceId, u.id, 'viewer');
      const ws = (await getWorkspace(db, p.data.workspaceId))!;
      return {
        id: ws.id,
        name: ws.name,
        slug: ws.slug,
        personal: ws.personal,
        role,
        createdAt: ws.createdAt.toISOString(),
      };
    });
  });

  internal.patch('/workspaces/:workspaceId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    const b = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const ws = await renameWorkspace(db, p.data.workspaceId, b.data.name);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'workspace.rename',
        target: b.data.name,
      });
      return { id: ws!.id, name: ws!.name };
    });
  });

  internal.delete('/workspaces/:workspaceId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'owner');
      const ws = await getWorkspace(db, p.data.workspaceId);
      if (ws?.personal) throw new TenancyError(409, 'Your personal workspace is removed with your account');
      await deleteWorkspace(db, p.data.workspaceId);
      await audit(db, {
        workspaceId: null,
        actorId: u.id,
        actorLogin: u.login,
        action: 'workspace.delete',
        target: ws?.name,
      });
      return { ok: true };
    });
  });

  // ── members ──
  internal.get('/workspaces/:workspaceId/members', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    return guard(reply, async () => {
      const role = await requireRole(db, p.data.workspaceId, u.id, 'viewer');
      return {
        members: await listMembers(db, p.data.workspaceId),
        invites: roleAtLeastAdmin(role) ? await listPendingInvites(db, p.data.workspaceId) : [],
      };
    });
  });

  const MemberParams = z.object({ workspaceId: z.uuid(), userId: z.uuid() });
  internal.patch('/workspaces/:workspaceId/members/:userId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = MemberParams.safeParse(req.params);
    const b = z.object({ role: WorkspaceRole }).safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      const mine = await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const theirs = await membershipRole(db, p.data.workspaceId, p.data.userId);
      // only owners grant or revoke ownership
      if ((b.data.role === 'owner' || theirs === 'owner') && mine !== 'owner')
        throw new TenancyError(403, 'Only owners can change ownership');
      await setMemberRole(db, p.data.workspaceId, p.data.userId, b.data.role);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'member.role',
        target: p.data.userId,
        detail: { role: b.data.role },
      });
      return { ok: true };
    });
  });

  internal.delete('/workspaces/:workspaceId/members/:userId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = MemberParams.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      const self = p.data.userId === u.id;
      const mine = await requireRole(db, p.data.workspaceId, u.id, self ? 'viewer' : 'admin');
      const theirs = await membershipRole(db, p.data.workspaceId, p.data.userId);
      if (!self && theirs === 'owner' && mine !== 'owner')
        throw new TenancyError(403, 'Only owners can remove owners');
      const ws = await getWorkspace(db, p.data.workspaceId);
      if (self && ws?.personal) throw new TenancyError(409, 'You cannot leave your personal workspace');
      await removeMember(db, p.data.workspaceId, p.data.userId);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: self ? 'member.leave' : 'member.remove',
        target: p.data.userId,
      });
      return { ok: true };
    });
  });

  // ── invites ──
  internal.post('/workspaces/:workspaceId/invites', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    const b = z.object({ role: z.enum(['admin', 'member', 'viewer']) }).safeParse(req.body);
    if (!u) return reply;
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      const inv = await createInvite(db, p.data.workspaceId, b.data.role, u.id);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'invite.create',
        detail: { role: b.data.role },
      });
      return { token: inv.token, expiresAt: inv.expiresAt.toISOString() };
    });
  });

  internal.delete('/workspaces/:workspaceId/invites/:inviteId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = z.object({ workspaceId: z.uuid(), inviteId: z.uuid() }).safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      await revokeInvite(db, p.data.workspaceId, p.data.inviteId);
      await audit(db, {
        workspaceId: p.data.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'invite.revoke',
      });
      return { ok: true };
    });
  });

  const TokenParams = z.object({ token: z.string().regex(/^inv_[A-Za-z0-9_-]{20,64}$/) });
  internal.get('/invites/:token', async (req, reply) => {
    const p = TokenParams.safeParse(req.params);
    const info = p.success ? await inviteInfo(db, p.data.token) : null;
    if (!info) return reply.code(404).send({ error: 'This invite link is invalid, expired or already used' });
    return info;
  });

  internal.post('/invites/:token/accept', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = TokenParams.safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(404).send({ error: 'invalid invite' });
    return guard(reply, async () => {
      const r = await acceptInvite(db, p.data.token, u.id);
      await audit(db, {
        workspaceId: r.workspaceId,
        actorId: u.id,
        actorLogin: u.login,
        action: 'member.join',
      });
      return r;
    });
  });

  // ── audit log ──
  internal.get('/workspaces/:workspaceId/audit', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = WsParams.safeParse(req.params);
    const q = z
      .object({
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .safeParse(req.query);
    if (!u) return reply;
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid request' });
    return guard(reply, async () => {
      await requireRole(db, p.data.workspaceId, u.id, 'admin');
      return { events: await listAudit(db, p.data.workspaceId, q.data) };
    });
  });

  // ── access ──
  /** The caller's access to a run: workspace role → viewer role, or `legacy` for repos without a workspace. */
  internal.get('/access/runs/:runId', async (req, reply) => {
    const u = await actor(db, req, reply);
    const p = z.object({ runId: z.uuid() }).safeParse(req.params);
    if (!u) return reply;
    if (!p.success) return reply.code(400).send({ error: 'invalid id' });
    const run = await getRun(db, p.data.runId);
    const repo = run && (await getRepo(db, run.repoId));
    if (!run || !repo) return reply.code(404).send({ error: 'run not found' });
    if (!repo.workspaceId)
      return { legacy: { owner: repo.owner, name: repo.name }, role: null, workspaceRole: null };
    const role = await membershipRole(db, repo.workspaceId, u.id);
    return {
      legacy: null,
      workspaceId: repo.workspaceId,
      workspaceRole: role,
      role: role ? viewerRoleFor(role) : null,
    };
  });

  // ── paginated runs ──
  const PageQuery = z.object({
    workspaceId: z.uuid().optional(),
    repoId: z.uuid().optional(),
    group: z.enum(['active', 'review', 'done', 'failed']).optional(),
    mine: z.enum(['1', 'true']).optional(),
    q: z.string().trim().max(100).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    /** Comma-separated owner/name list the caller may see via legacy GitHub permissions. */
    legacy: z.string().max(5000).optional(),
  });
  internal.get('/runs/page', async (req, reply) => {
    const u = await actor(db, req, reply);
    const q = PageQuery.safeParse(req.query);
    if (!u) return reply;
    if (!q.success) return reply.code(400).send({ error: 'invalid query' });
    const all = await listWorkspacesForUser(db, u.id);
    let workspaceIds = all.map((w) => w.id);
    if (q.data.workspaceId) {
      if (!workspaceIds.includes(q.data.workspaceId))
        return reply.code(404).send({ error: 'Workspace not found' });
      workspaceIds = [q.data.workspaceId];
    }
    const legacyRepos = q.data.workspaceId
      ? []
      : (q.data.legacy?.split(',').filter((x) => /^[\w.-]+\/[\w.-]+$/.test(x)) ?? []);
    const page = await listRunsPage(db, {
      workspaceIds,
      legacyRepos,
      ...(q.data.repoId ? { repoId: q.data.repoId } : {}),
      ...(q.data.group ? { status: STATUS_GROUPS[q.data.group] } : {}),
      ...(q.data.mine ? { createdBy: u.id } : {}),
      ...(q.data.q ? { q: q.data.q } : {}),
      ...(q.data.cursor ? { cursor: q.data.cursor } : {}),
      limit: q.data.limit,
    });
    return {
      items: page.items.map(({ run, repo }) => ({
        ...toRunSummary(run, repo),
        live: d.liveStats?.(run.id) ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  });
}

const roleAtLeastAdmin = (r: WorkspaceRole) => r === 'admin' || r === 'owner';
