// Phase 9.2: bring-your-own credentials, encrypted at rest (AES-256-GCM), write-only towards the dashboard.
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { isAiKind, type ConnectionKind } from '@air/shared';
import type { Db } from './client.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';
import * as s from './schema.ts';

export type ConnectionRow = typeof s.connections.$inferSelect;

/** What the dashboard may see: never the secret, only a short hint (last 4 chars). */
export interface ConnectionView {
  id: string;
  workspaceId: string;
  repoId: string | null;
  kind: ConnectionKind;
  label: string;
  method: string;
  meta: Record<string, unknown>;
  hint: string;
  verifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export const toConnectionView = (r: ConnectionRow): ConnectionView => ({
  id: r.id,
  workspaceId: r.workspaceId,
  repoId: r.repoId,
  kind: r.kind,
  label: r.label,
  method: r.method,
  meta: r.meta,
  hint: typeof r.meta.hint === 'string' ? r.meta.hint : '',
  verifiedAt: r.verifiedAt?.toISOString() ?? null,
  lastError: r.lastError,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export const secretHint = (secret: string) => (secret.length > 8 ? `…${secret.slice(-4)}` : '••••');

export interface ConnectionInput {
  workspaceId: string;
  repoId?: string | null;
  kind: ConnectionKind;
  label?: string;
  method?: 'token' | 'oauth' | 'local';
  secret: string;
  meta?: Record<string, unknown>;
  createdBy?: string | null;
}

const scope = (workspaceId: string, kind: ConnectionKind, repoId: string | null | undefined) =>
  and(
    eq(s.connections.workspaceId, workspaceId),
    eq(s.connections.kind, kind),
    repoId ? eq(s.connections.repoId, repoId) : isNull(s.connections.repoId),
  );

/** One connection per (workspace, kind, repo-or-workspace-wide). Re-saving replaces the secret. */
export async function upsertConnection(db: Db, keyHex: string, c: ConnectionInput): Promise<ConnectionRow> {
  const blob = encryptSecret(c.secret, keyHex);
  const meta = { ...(c.meta ?? {}), hint: c.method === 'local' ? 'local' : secretHint(c.secret) };
  return db.transaction(async (tx) => {
    const [cur] = await tx
      .select()
      .from(s.connections)
      .where(scope(c.workspaceId, c.kind, c.repoId))
      .for('update');
    if (cur) {
      const [row] = await tx
        .update(s.connections)
        .set({
          secretEncrypted: blob,
          label: c.label ?? cur.label,
          method: c.method ?? cur.method,
          meta,
          verifiedAt: null,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(s.connections.id, cur.id))
        .returning();
      return row!;
    }
    const [row] = await tx
      .insert(s.connections)
      .values({
        workspaceId: c.workspaceId,
        repoId: c.repoId ?? null,
        kind: c.kind,
        label: c.label ?? '',
        method: c.method ?? 'token',
        secretEncrypted: blob,
        meta,
        createdBy: c.createdBy ?? null,
      })
      .returning();
    return row!;
  });
}

export async function getConnection(db: Db, id: string): Promise<ConnectionRow | undefined> {
  const [r] = await db.select().from(s.connections).where(eq(s.connections.id, id));
  return r;
}

export async function listConnections(db: Db, workspaceId: string): Promise<ConnectionRow[]> {
  return db
    .select()
    .from(s.connections)
    .where(eq(s.connections.workspaceId, workspaceId))
    .orderBy(s.connections.kind, sql`${s.connections.repoId} nulls first`);
}

export async function deleteConnection(db: Db, workspaceId: string, id: string) {
  await db
    .delete(s.connections)
    .where(and(eq(s.connections.workspaceId, workspaceId), eq(s.connections.id, id)));
}

/** Merges non-secret settings (models, primary…); `undefined` values remove a key. */
export async function updateConnectionMeta(
  db: Db,
  id: string,
  patch: Record<string, unknown>,
  label?: string,
) {
  const cur = await getConnection(db, id);
  if (!cur) return undefined;
  const meta: Record<string, unknown> = { ...cur.meta, ...patch, hint: cur.meta.hint };
  for (const [k, v] of Object.entries(meta)) if (v === undefined) delete meta[k];
  const [row] = await db
    .update(s.connections)
    .set({ meta, ...(label !== undefined ? { label } : {}), updatedAt: new Date() })
    .where(eq(s.connections.id, id))
    .returning();
  return row;
}

export async function markConnectionChecked(
  db: Db,
  id: string,
  ok: boolean,
  error: string | null,
  meta?: Record<string, unknown>,
) {
  const cur = await getConnection(db, id);
  if (!cur) return undefined;
  const [row] = await db
    .update(s.connections)
    .set({
      verifiedAt: ok ? new Date() : null,
      lastError: ok ? null : (error ?? 'failed').slice(0, 500),
      ...(meta ? { meta: { ...cur.meta, ...meta, hint: cur.meta.hint } } : {}),
    })
    .where(eq(s.connections.id, id))
    .returning();
  return row;
}

export function decryptConnection(row: ConnectionRow, keyHex: string): string {
  return decryptSecret(row.secretEncrypted, keyHex);
}

export interface ResolvedCredential {
  connectionId: string;
  kind: ConnectionKind;
  secret: string;
  meta: Record<string, unknown>;
  source: 'repo' | 'workspace';
}

/**
 * Credential resolution (§9.2): a repo override beats the workspace default. For `kind: 'ai'` any AI provider
 * matches: a repo-level AI connection first, else the workspace's primary (`meta.primary`), else the newest.
 */
export async function resolveCredential(
  db: Db,
  keyHex: string,
  q: { workspaceId: string; repoId: string | null; kind: ConnectionKind | 'ai' },
): Promise<ResolvedCredential | null> {
  const rows = await db
    .select()
    .from(s.connections)
    .where(
      and(
        eq(s.connections.workspaceId, q.workspaceId),
        q.repoId
          ? or(isNull(s.connections.repoId), eq(s.connections.repoId, q.repoId))
          : isNull(s.connections.repoId),
      ),
    )
    .orderBy(desc(s.connections.updatedAt));
  const match = rows.filter((r) => (q.kind === 'ai' ? isAiKind(r.kind) : r.kind === q.kind));
  const pick =
    match.find((r) => r.repoId) ??
    match.find((r) => !r.repoId && r.meta.primary === true) ??
    match.find((r) => !r.repoId);
  if (!pick) return null;
  return {
    connectionId: pick.id,
    kind: pick.kind,
    secret: decryptSecret(pick.secretEncrypted, keyHex),
    meta: pick.meta,
    source: pick.repoId ? 'repo' : 'workspace',
  };
}

/** Marks one workspace-wide AI connection as the default for runs. */
export async function setPrimaryAi(db: Db, workspaceId: string, id: string) {
  const rows = await listConnections(db, workspaceId);
  for (const r of rows.filter((x) => isAiKind(x.kind) && !x.repoId))
    await db
      .update(s.connections)
      .set({ meta: { ...r.meta, primary: r.id === id } })
      .where(eq(s.connections.id, r.id));
}
