// Phase 9.1: users, workspaces, members, invites, audit log, workspace-scoped run pages.
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { roleAtLeast, type RunStatus, type WorkspaceRole } from '@air/shared';
import type { Db } from './client.ts';
import { hashToken } from './secrets.ts';
import * as s from './schema.ts';

export type UserRow = typeof s.users.$inferSelect;
export type WorkspaceRow = typeof s.workspaces.$inferSelect;

export class TenancyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const slugify = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workspace';

async function uniqueSlug(db: Db, base: string): Promise<string> {
  const root = slugify(base);
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? root : `${root}-${randomBytes(2).toString('hex')}`;
    const [hit] = await db
      .select({ id: s.workspaces.id })
      .from(s.workspaces)
      .where(eq(s.workspaces.slug, slug));
    if (!hit) return slug;
  }
  return `${root}-${randomBytes(6).toString('hex')}`;
}

export interface UserInput {
  provider: string;
  providerAccountId: string;
  login: string;
  name?: string | null;
  avatarUrl?: string | null;
  email?: string | null;
}

/** Signs a user in: upserts the row and guarantees a personal workspace (owner) on first sign-in. */
export async function upsertUser(db: Db, u: UserInput): Promise<{ user: UserRow; created: boolean }> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(s.users)
      .where(and(eq(s.users.provider, u.provider), eq(s.users.providerAccountId, u.providerAccountId)));
    if (existing) {
      const [user] = await tx
        .update(s.users)
        .set({
          login: u.login,
          name: u.name ?? existing.name,
          avatarUrl: u.avatarUrl ?? existing.avatarUrl,
          email: u.email ?? existing.email,
          lastSeenAt: new Date(),
        })
        .where(eq(s.users.id, existing.id))
        .returning();
      return { user: user!, created: false };
    }
    const [user] = await tx
      .insert(s.users)
      .values({
        provider: u.provider,
        providerAccountId: u.providerAccountId,
        login: u.login,
        name: u.name ?? null,
        avatarUrl: u.avatarUrl ?? null,
        email: u.email ?? null,
      })
      .returning();
    const [ws] = await tx
      .insert(s.workspaces)
      .values({
        name: u.name || u.login,
        slug: await uniqueSlug(tx as unknown as Db, u.login),
        personal: true,
        createdBy: user!.id,
      })
      .returning();
    await tx.insert(s.workspaceMembers).values({ workspaceId: ws!.id, userId: user!.id, role: 'owner' });
    return { user: user!, created: true };
  });
}

export async function getUser(db: Db, id: string): Promise<UserRow | undefined> {
  const [u] = await db.select().from(s.users).where(eq(s.users.id, id));
  return u;
}

export async function listWorkspacesForUser(db: Db, userId: string) {
  const rows = await db
    .select({ ws: s.workspaces, role: s.workspaceMembers.role })
    .from(s.workspaceMembers)
    .innerJoin(s.workspaces, eq(s.workspaces.id, s.workspaceMembers.workspaceId))
    .where(eq(s.workspaceMembers.userId, userId))
    .orderBy(desc(s.workspaces.personal), asc(s.workspaces.name));
  return rows.map((r) => ({
    id: r.ws.id,
    name: r.ws.name,
    slug: r.ws.slug,
    personal: r.ws.personal,
    role: r.role,
  }));
}

export async function membershipRole(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  const [m] = await db
    .select({ role: s.workspaceMembers.role })
    .from(s.workspaceMembers)
    .where(and(eq(s.workspaceMembers.workspaceId, workspaceId), eq(s.workspaceMembers.userId, userId)));
  return m?.role ?? null;
}

/** Throws 403 unless the user has at least `need` in the workspace. Returns the role. */
export async function requireRole(
  db: Db,
  workspaceId: string,
  userId: string,
  need: WorkspaceRole,
): Promise<WorkspaceRole> {
  const role = await membershipRole(db, workspaceId, userId);
  if (!roleAtLeast(role, need))
    throw new TenancyError(role ? 403 : 404, role ? `Requires ${need} role` : 'Workspace not found');
  return role!;
}

export async function getWorkspace(db: Db, id: string): Promise<WorkspaceRow | undefined> {
  const [w] = await db.select().from(s.workspaces).where(eq(s.workspaces.id, id));
  return w;
}

export async function createWorkspace(db: Db, name: string, userId: string): Promise<WorkspaceRow> {
  return db.transaction(async (tx) => {
    const [ws] = await tx
      .insert(s.workspaces)
      .values({ name, slug: await uniqueSlug(tx as unknown as Db, name), createdBy: userId })
      .returning();
    await tx.insert(s.workspaceMembers).values({ workspaceId: ws!.id, userId, role: 'owner' });
    return ws!;
  });
}

export async function renameWorkspace(db: Db, id: string, name: string) {
  const [w] = await db.update(s.workspaces).set({ name }).where(eq(s.workspaces.id, id)).returning();
  return w;
}

export async function deleteWorkspace(db: Db, id: string) {
  await db.delete(s.workspaces).where(eq(s.workspaces.id, id));
}

/** Members with public profile fields only (other members' emails are never exposed). */
export async function listMembers(db: Db, workspaceId: string) {
  const rows = await db
    .select({ m: s.workspaceMembers, u: s.users })
    .from(s.workspaceMembers)
    .innerJoin(s.users, eq(s.users.id, s.workspaceMembers.userId))
    .where(eq(s.workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(s.users.login));
  return rows.map((r) => ({
    userId: r.u.id,
    login: r.u.login,
    name: r.u.name,
    avatarUrl: r.u.avatarUrl,
    role: r.m.role,
    joinedAt: r.m.createdAt.toISOString(),
  }));
}

async function ownerCount(db: Db, workspaceId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.workspaceMembers)
    .where(and(eq(s.workspaceMembers.workspaceId, workspaceId), eq(s.workspaceMembers.role, 'owner')));
  return r?.n ?? 0;
}

export async function setMemberRole(db: Db, workspaceId: string, userId: string, role: WorkspaceRole) {
  const cur = await membershipRole(db, workspaceId, userId);
  if (!cur) throw new TenancyError(404, 'Member not found');
  if (cur === 'owner' && role !== 'owner' && (await ownerCount(db, workspaceId)) <= 1)
    throw new TenancyError(409, 'A workspace needs at least one owner');
  await db
    .update(s.workspaceMembers)
    .set({ role })
    .where(and(eq(s.workspaceMembers.workspaceId, workspaceId), eq(s.workspaceMembers.userId, userId)));
}

export async function removeMember(db: Db, workspaceId: string, userId: string) {
  const cur = await membershipRole(db, workspaceId, userId);
  if (!cur) return;
  if (cur === 'owner' && (await ownerCount(db, workspaceId)) <= 1)
    throw new TenancyError(409, 'A workspace needs at least one owner');
  await db
    .delete(s.workspaceMembers)
    .where(and(eq(s.workspaceMembers.workspaceId, workspaceId), eq(s.workspaceMembers.userId, userId)));
}

export const INVITE_TTL_MS = 7 * 24 * 3600_000;

/** Single-use invite link token (only its hash is stored). Owners are made by promotion, not invite. */
export async function createInvite(
  db: Db,
  workspaceId: string,
  role: Exclude<WorkspaceRole, 'owner'>,
  createdBy: string,
) {
  const token = `inv_${randomBytes(24).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  await db
    .insert(s.workspaceInvites)
    .values({ workspaceId, tokenHash: hashToken(token), role, createdBy, expiresAt });
  return { token, expiresAt };
}

export async function inviteInfo(db: Db, token: string) {
  const [row] = await db
    .select({ inv: s.workspaceInvites, ws: s.workspaces })
    .from(s.workspaceInvites)
    .innerJoin(s.workspaces, eq(s.workspaces.id, s.workspaceInvites.workspaceId))
    .where(eq(s.workspaceInvites.tokenHash, hashToken(token)));
  if (!row || row.inv.usedAt || row.inv.expiresAt < new Date()) return null;
  return {
    workspaceId: row.ws.id,
    workspaceName: row.ws.name,
    role: row.inv.role,
    expiresAt: row.inv.expiresAt.toISOString(),
  };
}

export async function acceptInvite(db: Db, token: string, userId: string) {
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .update(s.workspaceInvites)
      .set({ usedAt: new Date(), usedBy: userId })
      .where(
        and(
          eq(s.workspaceInvites.tokenHash, hashToken(token)),
          isNull(s.workspaceInvites.usedAt),
          gt(s.workspaceInvites.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!inv) throw new TenancyError(410, 'This invite link is invalid, expired or already used');
    // never downgrade an existing member
    const [m] = await tx
      .select()
      .from(s.workspaceMembers)
      .where(and(eq(s.workspaceMembers.workspaceId, inv.workspaceId), eq(s.workspaceMembers.userId, userId)));
    if (!m)
      await tx.insert(s.workspaceMembers).values({ workspaceId: inv.workspaceId, userId, role: inv.role });
    return { workspaceId: inv.workspaceId };
  });
}

export async function listPendingInvites(db: Db, workspaceId: string) {
  const rows = await db
    .select()
    .from(s.workspaceInvites)
    .where(
      and(
        eq(s.workspaceInvites.workspaceId, workspaceId),
        isNull(s.workspaceInvites.usedAt),
        gt(s.workspaceInvites.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(s.workspaceInvites.createdAt));
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function revokeInvite(db: Db, workspaceId: string, id: string) {
  await db
    .delete(s.workspaceInvites)
    .where(and(eq(s.workspaceInvites.workspaceId, workspaceId), eq(s.workspaceInvites.id, id)));
}

// ---------------- audit ----------------
export async function audit(
  db: Db,
  e: {
    workspaceId: string | null;
    actorId: string | null;
    actorLogin: string;
    action: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
) {
  await db.insert(s.auditEvents).values({
    workspaceId: e.workspaceId,
    actorId: e.actorId,
    actorLogin: e.actorLogin,
    action: e.action,
    target: e.target ?? null,
    detail: e.detail ?? {},
  });
}

export async function listAudit(db: Db, workspaceId: string, opts: { limit?: number; before?: number } = {}) {
  const rows = await db
    .select()
    .from(s.auditEvents)
    .where(
      and(
        eq(s.auditEvents.workspaceId, workspaceId),
        opts.before ? lt(s.auditEvents.id, opts.before) : undefined,
      ),
    )
    .orderBy(desc(s.auditEvents.id))
    .limit(Math.min(opts.limit ?? 50, 200));
  return rows.map((r) => ({
    id: r.id,
    actorLogin: r.actorLogin,
    action: r.action,
    target: r.target,
    detail: r.detail,
    at: r.at.toISOString(),
  }));
}

// ---------------- repo access + run pages ----------------
/** Workspace role on a repo for a user; `undefined` when the repo is legacy (no workspace). */
export async function repoRoleForUser(
  db: Db,
  repoId: string,
  userId: string,
): Promise<WorkspaceRole | null | undefined> {
  const [r] = await db.select({ ws: s.repos.workspaceId }).from(s.repos).where(eq(s.repos.id, repoId));
  if (!r) return null;
  if (!r.ws) return undefined;
  return membershipRole(db, r.ws, userId);
}

export interface RunCursor {
  createdAt: string;
  id: string;
}
export const encodeCursor = (c: RunCursor) => Buffer.from(`${c.createdAt}|${c.id}`).toString('base64url');
export function decodeCursor(v: string | undefined): RunCursor | null {
  if (!v) return null;
  const [createdAt, id] = Buffer.from(v, 'base64url').toString('utf8').split('|');
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return { createdAt, id };
}

export interface RunPageQuery {
  /** Workspaces the caller may see. */
  workspaceIds: string[];
  /** Legacy repos (no workspace) the caller may see, by "owner/name". */
  legacyRepos?: string[];
  repoId?: string;
  status?: RunStatus[];
  createdBy?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

/** Keyset pagination over runs, newest first, scoped to what the caller can see (Phase 9.4). */
export async function listRunsPage(db: Db, p: RunPageQuery) {
  const limit = Math.min(Math.max(p.limit ?? 25, 1), 100);
  const cur = decodeCursor(p.cursor);
  const scope: SQL[] = [];
  if (p.workspaceIds.length) scope.push(inArray(s.repos.workspaceId, p.workspaceIds));
  for (const full of p.legacyRepos ?? []) {
    const [owner, name] = full.split('/');
    if (owner && name)
      scope.push(and(isNull(s.repos.workspaceId), eq(s.repos.owner, owner), eq(s.repos.name, name))!);
  }
  if (!scope.length) return { items: [], nextCursor: null as string | null };
  const like = p.q ? `%${p.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const where = and(
    or(...scope),
    p.repoId ? eq(s.runs.repoId, p.repoId) : undefined,
    p.status?.length ? inArray(s.runs.status, p.status) : undefined,
    p.createdBy ? eq(s.runs.createdBy, p.createdBy) : undefined,
    like
      ? or(
          ilike(s.runs.branch, like),
          ilike(sql`${s.repos.owner} || '/' || ${s.repos.name}`, like),
          ilike(sql`coalesce(${s.runs.meta}->>'prTitle', '')`, like),
          ilike(s.runs.headSha, like),
        )
      : undefined,
    cur
      ? or(
          lt(s.runs.createdAt, new Date(cur.createdAt)),
          and(eq(s.runs.createdAt, new Date(cur.createdAt)), lt(s.runs.id, cur.id)),
        )
      : undefined,
  );
  const rows = await db
    .select({ run: s.runs, repo: s.repos })
    .from(s.runs)
    .innerJoin(s.repos, eq(s.repos.id, s.runs.repoId))
    .where(where)
    .orderBy(desc(s.runs.createdAt), desc(s.runs.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ createdAt: last.run.createdAt.toISOString(), id: last.run.id })
        : null,
  };
}

// ---------- Phase 9.6: quotas ----------

const QUOTA_ACTIVE: RunStatus[] = [
  'pending_preview',
  'planning',
  'awaiting_plan_approval',
  'queued',
  'running',
  'paused',
];

/** Active runs and runs created in the last 24 h, across all repos of a workspace. */
export async function workspaceRunCounts(db: Db, workspaceId: string) {
  const [row] = await db
    .select({
      active: sql<number>`count(*) filter (where ${inArray(s.runs.status, QUOTA_ACTIVE)})`.mapWith(Number),
      day: sql<number>`count(*) filter (where ${s.runs.createdAt} > now() - interval '24 hours')`.mapWith(
        Number,
      ),
    })
    .from(s.runs)
    .innerJoin(s.repos, eq(s.repos.id, s.runs.repoId))
    .where(eq(s.repos.workspaceId, workspaceId));
  return { active: row?.active ?? 0, day: row?.day ?? 0 };
}

/** Null when a new run is allowed, else the reason (limits of 0 mean unlimited). */
export async function quotaReason(
  db: Db,
  workspaceId: string,
  limits: { maxActive: number; maxPerDay: number },
): Promise<string | null> {
  if (!limits.maxActive && !limits.maxPerDay) return null;
  const c = await workspaceRunCounts(db, workspaceId);
  if (limits.maxActive && c.active >= limits.maxActive)
    return `This workspace already has ${c.active} active runs (limit ${limits.maxActive}). Finish or cancel one first.`;
  if (limits.maxPerDay && c.day >= limits.maxPerDay)
    return `This workspace started ${c.day} runs in the last 24 hours (limit ${limits.maxPerDay}). Try again later.`;
  return null;
}

// ---------- Phase 9.6: account deletion ----------

export interface DeletionPlan {
  /** Workspaces where the user is the only member: deleted with their repos, runs and connections. */
  deletes: { id: string; name: string }[];
  /** Shared workspaces the user simply leaves. */
  leaves: { id: string; name: string }[];
  /** Shared workspaces where the user is the only owner: ownership must be transferred first. */
  blocked: { id: string; name: string }[];
}

export async function accountDeletionPlan(db: Db, userId: string): Promise<DeletionPlan> {
  const mine = await db
    .select({ id: s.workspaces.id, name: s.workspaces.name, role: s.workspaceMembers.role })
    .from(s.workspaceMembers)
    .innerJoin(s.workspaces, eq(s.workspaces.id, s.workspaceMembers.workspaceId))
    .where(eq(s.workspaceMembers.userId, userId));
  const plan: DeletionPlan = { deletes: [], leaves: [], blocked: [] };
  for (const w of mine) {
    const [c] = await db
      .select({
        members: sql<number>`count(*)::int`,
        owners: sql<number>`count(*) filter (where ${s.workspaceMembers.role} = 'owner')::int`,
      })
      .from(s.workspaceMembers)
      .where(eq(s.workspaceMembers.workspaceId, w.id));
    const ref = { id: w.id, name: w.name };
    if ((c?.members ?? 0) <= 1) plan.deletes.push(ref);
    else if (w.role === 'owner' && (c?.owners ?? 0) <= 1) plan.blocked.push(ref);
    else plan.leaves.push(ref);
  }
  return plan;
}

/**
 * Deletes the user: solo workspaces go with everything in them (FK cascades), shared ones are left, and the
 * user row goes last (memberships cascade; created_by / actor ids become null, audit logins stay).
 * Refuses (409) while the user is the last owner of a shared workspace.
 */
export async function deleteAccount(db: Db, userId: string): Promise<DeletionPlan> {
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const plan = await accountDeletionPlan(t, userId);
    if (plan.blocked.length)
      throw new TenancyError(409, `Transfer ownership first: ${plan.blocked.map((w) => w.name).join(', ')}`);
    if (plan.deletes.length)
      await tx.delete(s.workspaces).where(
        inArray(
          s.workspaces.id,
          plan.deletes.map((w) => w.id),
        ),
      );
    await tx.delete(s.users).where(eq(s.users.id, userId));
    return plan;
  });
}
