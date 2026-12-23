import { fail, redirect } from '@sveltejs/kit';
import { roleAtLeast, WorkspaceRole } from '@air/shared';
import { z } from 'zod';
import { OrchestratorError, tenancy } from '#lib/server/orchestrator.ts';
import { requireWorkspace, WS_COOKIE } from '#lib/server/workspace.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
  const { uid, workspace } = await requireWorkspace(event, event.params.id);
  const admin = roleAtLeast(workspace.role, 'admin');
  const [members, audit] = await Promise.all([
    tenancy.members(uid, workspace.id),
    admin ? tenancy.audit(uid, workspace.id).then((r) => r.events) : Promise.resolve([]),
  ]);
  return { workspace, members: members.members, invites: members.invites, audit, admin, me: uid };
};

/** Runs an orchestrator call and turns its errors into a form failure with the server's message. */
async function act<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof OrchestratorError)
      return fail(e.status, { error: (e.body as { error?: string } | null)?.error ?? e.message });
    throw e;
  }
}

export const actions: Actions = {
  rename: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'admin');
    const name = z
      .string()
      .trim()
      .min(1)
      .max(80)
      .safeParse((await event.request.formData()).get('name'));
    if (!name.success) return fail(400, { error: 'Name is required' });
    return act(() => tenancy.renameWorkspace(uid, workspace.id, name.data));
  },
  invite: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'admin');
    const role = z
      .enum(['admin', 'member', 'viewer'])
      .safeParse((await event.request.formData()).get('role'));
    if (!role.success) return fail(400, { error: 'Pick a role' });
    const r = await act(() => tenancy.invite(uid, workspace.id, role.data));
    if ('token' in r)
      return {
        inviteUrl: new URL(`/invite/${r.token}`, event.url.origin).toString(),
        expiresAt: r.expiresAt,
      };
    return r;
  },
  revoke: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'admin');
    const id = z.uuid().safeParse((await event.request.formData()).get('inviteId'));
    if (!id.success) return fail(400, { error: 'invalid invite' });
    return act(() => tenancy.revokeInvite(uid, workspace.id, id.data));
  },
  role: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'admin');
    const f = await event.request.formData();
    const b = z
      .object({ userId: z.uuid(), role: WorkspaceRole })
      .safeParse({ userId: f.get('userId'), role: f.get('role') });
    if (!b.success) return fail(400, { error: 'invalid request' });
    return act(() => tenancy.setRole(uid, workspace.id, b.data.userId, b.data.role));
  },
  remove: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'viewer');
    const userId = z.uuid().safeParse((await event.request.formData()).get('userId'));
    if (!userId.success) return fail(400, { error: 'invalid member' });
    const r = await act(() => tenancy.removeMember(uid, workspace.id, userId.data));
    if (userId.data === uid && !('status' in r)) {
      event.cookies.delete(WS_COOKIE, { path: '/' });
      redirect(303, '/');
    }
    return r;
  },
  delete: async (event) => {
    const { uid, workspace } = await requireWorkspace(event, event.params.id, 'owner');
    const confirm = (await event.request.formData()).get('confirm');
    if (confirm !== workspace.name) return fail(400, { error: 'The name does not match' });
    const r = await act(() => tenancy.deleteWorkspace(uid, workspace.id));
    if ('status' in r) return r;
    event.cookies.delete(WS_COOKIE, { path: '/' });
    redirect(303, '/');
  },
};
