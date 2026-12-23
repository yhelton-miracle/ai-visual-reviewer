import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createRun, createTestDb, setRunStatus, updateRun, upsertRepo } from '@air/db';
import { defaultConfig } from '@air/shared';
import { buildApp } from '../src/app.ts';

const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: '',
};
let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
const auth = { authorization: `Bearer ${env.INTERNAL_API_SECRET}` };

async function signIn(login: string, email?: string) {
  const r = await app.inject({
    method: 'POST',
    url: '/internal/users/upsert',
    headers: auth,
    payload: {
      provider: 'github',
      providerAccountId: `id-${login}`,
      login,
      name: login.toUpperCase(),
      email,
    },
  });
  expect(r.statusCode).toBe(200);
  return r.json() as {
    user: { id: string };
    created: boolean;
    workspaces: { id: string; personal: boolean; role: string }[];
  };
}
const as = (userId: string) => ({ ...auth, 'x-user-id': userId });

beforeAll(async () => {
  h = await createTestDb('tenancy');
  ({ app } = await buildApp({ env, db: h.db, logger: false }));
});
afterAll(async () => {
  await app?.close();
  await h?.close();
});

describe('Phase 9.1 identity + workspaces', () => {
  let alice: Awaited<ReturnType<typeof signIn>>;
  let bob: Awaited<ReturnType<typeof signIn>>;
  let team = '';

  it('creates a personal workspace on first sign-in, and only then', async () => {
    alice = await signIn('alice', 'alice@example.com');
    expect(alice.created).toBe(true);
    expect(alice.workspaces).toEqual([expect.objectContaining({ personal: true, role: 'owner' })]);
    const again = await signIn('alice');
    expect(again.created).toBe(false);
    expect(again.workspaces).toHaveLength(1);
    bob = await signIn('bob', 'bob@example.com');
  });

  it('rejects unknown users and missing auth', async () => {
    expect((await app.inject({ url: '/internal/me', headers: auth })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/internal/me', headers: { 'x-user-id': alice.user.id } })).statusCode,
    ).toBe(401);
  });

  it('invites with a single-use link and never leaks other members’ emails', async () => {
    const ws = await app.inject({
      method: 'POST',
      url: '/internal/workspaces',
      headers: as(alice.user.id),
      payload: { name: 'Acme QA' },
    });
    team = ws.json().id;
    // bob cannot see it yet
    expect(
      (await app.inject({ url: `/internal/workspaces/${team}`, headers: as(bob.user.id) })).statusCode,
    ).toBe(404);
    const inv = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${team}/invites`,
      headers: as(alice.user.id),
      payload: { role: 'member' },
    });
    const { token } = inv.json();
    expect((await app.inject({ url: `/internal/invites/${token}`, headers: auth })).json()).toMatchObject({
      workspaceName: 'Acme QA',
      role: 'member',
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/internal/invites/${token}/accept`,
          headers: as(bob.user.id),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/internal/invites/${token}/accept`,
          headers: as(bob.user.id),
        })
      ).statusCode,
    ).toBe(410);
    const members = await app.inject({
      url: `/internal/workspaces/${team}/members`,
      headers: as(bob.user.id),
    });
    expect(members.json().members.map((m: { login: string }) => m.login)).toEqual(['alice', 'bob']);
    expect(JSON.stringify(members.json())).not.toContain('@example.com');
    expect(members.json().invites).toEqual([]); // members don't see pending invites
  });

  it('enforces roles: members cannot invite, admins cannot grant ownership, last owner stays', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/internal/workspaces/${team}/invites`,
          headers: as(bob.user.id),
          payload: { role: 'viewer' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/internal/workspaces/${team}/members/${bob.user.id}`,
          headers: as(alice.user.id),
          payload: { role: 'admin' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/internal/workspaces/${team}/members/${bob.user.id}`,
          headers: as(bob.user.id),
          payload: { role: 'owner' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/internal/workspaces/${team}/members/${alice.user.id}`,
          headers: as(alice.user.id),
          payload: { role: 'member' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/internal/workspaces/${alice.workspaces[0]!.id}/members/${alice.user.id}`,
          headers: as(alice.user.id),
        })
      ).statusCode,
    ).toBe(409);
    const log = await app.inject({ url: `/internal/workspaces/${team}/audit`, headers: as(alice.user.id) });
    expect(log.json().events.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['workspace.create', 'invite.create', 'member.join', 'member.role']),
    );
  });

  it('paginates runs with a keyset cursor, scoped per workspace, with filters', async () => {
    const teamRepo = await upsertRepo(h.db, { owner: 'acme', name: 'shop', workspaceId: team });
    const aliceRepo = await upsertRepo(h.db, {
      owner: 'alice',
      name: 'side',
      workspaceId: alice.workspaces[0]!.id,
    });
    const base = Date.parse('2026-01-01T00:00:00Z');
    for (let i = 0; i < 60; i++) {
      const run = await createRun(h.db, {
        repoId: teamRepo.id,
        branch: i % 2 ? 'feat/cart' : 'fix/login',
        headSha: `sha${i}`,
        trigger: 'manual',
        config: defaultConfig(),
        createdBy: i < 10 ? bob.user.id : alice.user.id,
      });
      // identical timestamps for pairs exercise the id tiebreaker
      await updateRun(h.db, run.id, { createdAt: new Date(base + Math.floor(i / 2) * 1000) });
      if (i % 3 === 0) await setRunStatus(h.db, run.id, 'failed');
    }
    await createRun(h.db, {
      repoId: aliceRepo.id,
      branch: 'main',
      headSha: 'x',
      trigger: 'manual',
      config: defaultConfig(),
    });

    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await app.inject({
        url: `/internal/runs/page?workspaceId=${team}&limit=25${cursor ? `&cursor=${cursor}` : ''}`,
        headers: as(bob.user.id),
      });
      expect(r.statusCode).toBe(200);
      const body = r.json() as {
        items: { id: string; createdAt: string; repoId: string }[];
        nextCursor: string | null;
      };
      for (const it of body.items) {
        expect(seen.has(it.id)).toBe(false);
        expect(it.repoId).toBe(teamRepo.id);
        seen.add(it.id);
      }
      cursor = body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen.size).toBe(60);

    // bob is not in alice's personal workspace: all-workspaces view excludes it, explicit request 404s
    const all = await app.inject({ url: '/internal/runs/page?limit=100', headers: as(bob.user.id) });
    expect(all.json().items).toHaveLength(60);
    expect(
      (
        await app.inject({
          url: `/internal/runs/page?workspaceId=${alice.workspaces[0]!.id}`,
          headers: as(bob.user.id),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: '/internal/runs/page?limit=100', headers: as(alice.user.id) })).json().items,
    ).toHaveLength(61);

    const failed = await app.inject({
      url: `/internal/runs/page?workspaceId=${team}&group=failed&limit=100`,
      headers: as(bob.user.id),
    });
    expect(failed.json().items).toHaveLength(20);
    const mine = await app.inject({ url: `/internal/runs/page?mine=1&limit=100`, headers: as(bob.user.id) });
    expect(mine.json().items).toHaveLength(10);
    const search = await app.inject({
      url: `/internal/runs/page?q=cart&limit=100`,
      headers: as(bob.user.id),
    });
    expect(search.json().items).toHaveLength(30);
    expect(
      (await app.inject({ url: `/internal/runs/page?q=100%25&limit=100`, headers: as(bob.user.id) })).json()
        .items,
    ).toHaveLength(0);
  });

  it('reports run access from the workspace role', async () => {
    const page = await app.inject({
      url: `/internal/runs/page?workspaceId=${team}&limit=1`,
      headers: as(bob.user.id),
    });
    const runId = page.json().items[0].id;
    expect(
      (await app.inject({ url: `/internal/access/runs/${runId}`, headers: as(bob.user.id) })).json(),
    ).toMatchObject({ role: 'reviewer', workspaceRole: 'admin' });
    const carol = await signIn('carol');
    expect(
      (await app.inject({ url: `/internal/access/runs/${runId}`, headers: as(carol.user.id) })).json(),
    ).toMatchObject({ role: null });
  });
});

describe('Phase 9.6 account deletion', () => {
  it('deletes solo workspaces with their repos, leaves shared ones, and refuses while last owner', async () => {
    const dave = await signIn('dave');
    const erin = await signIn('erin');
    const personal = dave.workspaces[0]!.id;
    const repo = await upsertRepo(h.db, { owner: 'dave', name: 'solo', workspaceId: personal });
    const team = (
      await app.inject({
        method: 'POST',
        url: '/internal/workspaces',
        headers: as(dave.user.id),
        payload: { name: 'Dave & Erin' },
      })
    ).json().id as string;
    const inv = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${team}/invites`,
      headers: as(dave.user.id),
      payload: { role: 'member' },
    });
    const { token } = inv.json() as { token: string };
    await app.inject({ method: 'POST', url: `/internal/invites/${token}/accept`, headers: as(erin.user.id) });

    const plan = (await app.inject({ url: '/internal/me/deletion', headers: as(dave.user.id) })).json();
    expect(plan.deletes.map((w: { id: string }) => w.id)).toEqual([personal]);
    expect(plan.blocked.map((w: { id: string }) => w.id)).toEqual([team]);

    const del = (confirm: string) =>
      app.inject({ method: 'DELETE', url: '/internal/me', headers: as(dave.user.id), payload: { confirm } });
    expect((await del('not-dave')).statusCode).toBe(400);
    expect((await del('dave')).statusCode).toBe(409);

    await app.inject({
      method: 'PATCH',
      url: `/internal/workspaces/${team}/members/${erin.user.id}`,
      headers: as(dave.user.id),
      payload: { role: 'owner' },
    });
    const ok = await del('dave');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ deletedWorkspaces: 1, leftWorkspaces: 1 });

    expect((await app.inject({ url: '/internal/me', headers: as(dave.user.id) })).statusCode).toBe(401);
    const { getRepo } = await import('@air/db');
    expect(await getRepo(h.db, repo.id)).toBeFalsy();
    const members = (
      await app.inject({ url: `/internal/workspaces/${team}/members`, headers: as(erin.user.id) })
    ).json();
    expect(members.members.map((m: { login: string }) => m.login)).toEqual(['erin']);
    const auditLog = (
      await app.inject({ url: `/internal/workspaces/${team}/audit`, headers: as(erin.user.id) })
    ).json();
    expect(JSON.stringify(auditLog)).toContain('member.account_deleted');
  });
});
