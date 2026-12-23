import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FastifyInstance } from 'fastify';
import { createRun, createTestDb, getRepo, resolveCredential, upsertRepo, schema } from '@air/db';
import { defaultConfig } from '@air/shared';
import { buildApp } from '../src/app.ts';
import { makeIntegrationResolver } from '../src/connections/resolver.ts';
import { SlackClient } from '../src/review/integrations.ts';

const KEY = 'ab'.repeat(32);
const SLACK = 'http://slack.test/api';
const CU = 'http://clickup.test/api/v2';
const GH = 'http://github.test';
const env = {
  JWT_SECRET: 'j'.repeat(32),
  WORKER_SHARED_SECRET: 'w'.repeat(32),
  INTERNAL_API_SECRET: 'i'.repeat(32),
  DASHBOARD_URL: 'http://localhost:5180',
  LOG_LEVEL: 'warn' as const,
  NODE_ENV: 'test' as const,
  PRODUCTION_URL_DENYLIST: '',
  SECRETS_ENCRYPTION_KEY: KEY,
  SLACK_API_BASE: SLACK,
  CLICKUP_API_BASE: CU,
  GITHUB_API_BASE: GH,
  SLACK_CLIENT_ID: 'slack-client',
  SLACK_CLIENT_SECRET: 'slack-secret',
};
const GOOD_ANTHROPIC = 'sk-ant-api03-good-key-123456';
const seenKeys: string[] = [];
const server = setupServer(
  http.get('https://api.anthropic.com/v1/models', ({ request }) => {
    seenKeys.push(request.headers.get('x-api-key') ?? '');
    return request.headers.get('x-api-key') === GOOD_ANTHROPIC
      ? HttpResponse.json({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }] })
      : HttpResponse.json(
          { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
          { status: 401 },
        );
  }),
  http.get('https://generativelanguage.googleapis.com/v1beta/openai/models', () =>
    HttpResponse.json({ data: [{ id: 'models/gemini-x-pro' }, { id: 'models/text-embedding-004' }] }),
  ),
  http.post(`${SLACK}/auth.test`, ({ request }) =>
    HttpResponse.json(
      request.headers.get('authorization') === 'Bearer xoxb-team-token'
        ? { ok: true, team: 'Acme', user: 'reviewer-bot' }
        : { ok: false, error: 'invalid_auth' },
    ),
  ),
  http.post(`${SLACK}/oauth.v2.access`, async ({ request }) => {
    const f = new URLSearchParams(await request.text());
    return HttpResponse.json(
      f.get('code') === 'good-code' && f.get('client_secret') === 'slack-secret'
        ? { ok: true, access_token: 'xoxb-team-token', team: { name: 'Acme' } }
        : { ok: false, error: 'invalid_code' },
    );
  }),
  http.get(`${CU}/user`, () => HttpResponse.json({ user: { username: 'qa-lead' } })),
);

let h: Awaited<ReturnType<typeof createTestDb>>;
let app: FastifyInstance;
const auth = { authorization: `Bearer ${env.INTERNAL_API_SECRET}` };
let owner = '';
let member = '';
let ws = '';
const as = (id: string) => ({ ...auth, 'x-user-id': id });

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  h = await createTestDb('connections');
  ({ app } = await buildApp({ env, db: h.db, logger: false }));
  const signIn = async (login: string) =>
    (
      await app.inject({
        method: 'POST',
        url: '/internal/users/upsert',
        headers: auth,
        payload: { provider: 'github', providerAccountId: login, login },
      })
    ).json() as { user: { id: string } };
  owner = (await signIn('owner')).user.id;
  member = (await signIn('member')).user.id;
  ws = (
    await app.inject({
      method: 'POST',
      url: '/internal/workspaces',
      headers: as(owner),
      payload: { name: 'Team' },
    })
  ).json().id;
  const { token } = (
    await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/invites`,
      headers: as(owner),
      payload: { role: 'member' },
    })
  ).json();
  await app.inject({ method: 'POST', url: `/internal/invites/${token}/accept`, headers: as(member) });
});
afterAll(async () => {
  server.close();
  await app?.close();
  await h?.close();
});

describe('Phase 9.2 connections', () => {
  it('verifies before saving and never returns the secret', async () => {
    const bad = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(owner),
      payload: { kind: 'anthropic', secret: 'sk-ant-api03-wrong-key-0000' },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toContain('invalid x-api-key');
    const shape = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(owner),
      payload: { kind: 'slack', secret: 'not-a-slack-token' },
    });
    expect(shape.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(owner),
      payload: { kind: 'anthropic', secret: GOOD_ANTHROPIC },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().connection).toMatchObject({ kind: 'anthropic', hint: '…3456', meta: { primary: true } });
    expect(ok.json().connection.meta.models).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    const list = await app.inject({ url: `/internal/workspaces/${ws}/connections`, headers: as(member) });
    expect(list.statusCode).toBe(200);
    expect(JSON.stringify(list.json())).not.toContain(GOOD_ANTHROPIC);
    // the column is ciphertext
    const [row] = await h.db.select().from(schema.connections);
    expect(row!.secretEncrypted.toString('utf8')).not.toContain(GOOD_ANTHROPIC);
  });

  it('lets only admins change connections; members may test', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(member),
      payload: { kind: 'clickup', secret: 'pk_12345678_ABCDEFGH' },
    });
    expect(put.statusCode).toBe(403);
    const { connections } = (
      await app.inject({ url: `/internal/workspaces/${ws}/connections`, headers: as(member) })
    ).json();
    const test = await app.inject({
      method: 'POST',
      url: `/internal/workspaces/${ws}/connections/${connections[0].id}/test`,
      headers: as(member),
    });
    expect(test.json().check).toMatchObject({ ok: true });
    expect(seenKeys.at(-1)).toBe(GOOD_ANTHROPIC);
  });

  it('filters model lists and lets admins pick models and the primary provider', async () => {
    const g = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(owner),
      payload: { kind: 'gemini', secret: 'AIzaSyFAKEFAKEFAKE' },
    });
    expect(g.json().connection.meta.models).toEqual(['gemini-x-pro']);
    expect(g.json().connection.meta.primary).toBeUndefined();
    const patch = await app.inject({
      method: 'PATCH',
      url: `/internal/workspaces/${ws}/connections/${g.json().connection.id}`,
      headers: as(owner),
      payload: { primary: true, plannerModel: 'gemini-x-pro', executorModel: 'gemini-x-pro' },
    });
    expect(patch.json().connection.meta).toMatchObject({ primary: true, plannerModel: 'gemini-x-pro' });
    const cred = await resolveCredential(h.db, KEY, { workspaceId: ws, repoId: null, kind: 'ai' });
    expect(cred).toMatchObject({ kind: 'gemini', source: 'workspace', secret: 'AIzaSyFAKEFAKEFAKE' });
  });

  it('resolves a repo override before the workspace default, and isolates workspaces', async () => {
    const repo = await upsertRepo(h.db, { owner: 'team', name: 'app', workspaceId: ws });
    const r = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${ws}/connections`,
      headers: as(owner),
      payload: { kind: 'anthropic', repoId: repo.id, secret: GOOD_ANTHROPIC },
    });
    expect(r.statusCode).toBe(200);
    expect(
      await resolveCredential(h.db, KEY, { workspaceId: ws, repoId: repo.id, kind: 'ai' }),
    ).toMatchObject({
      kind: 'anthropic',
      source: 'repo',
    });
    // another workspace's repo cannot be targeted
    const other = (
      await app.inject({
        method: 'POST',
        url: '/internal/workspaces',
        headers: as(member),
        payload: { name: 'Mine' },
      })
    ).json().id;
    const foreign = await app.inject({
      method: 'PUT',
      url: `/internal/workspaces/${other}/connections`,
      headers: as(member),
      payload: { kind: 'anthropic', repoId: repo.id, secret: GOOD_ANTHROPIC },
    });
    expect(foreign.statusCode).toBe(404);
    expect(await resolveCredential(h.db, KEY, { workspaceId: other, repoId: null, kind: 'ai' })).toBeNull();
  });

  it('installs Slack via OAuth and delivers with the workspace token, not the server one', async () => {
    const ex = await app.inject({
      method: 'POST',
      url: '/internal/oauth/slack/exchange',
      headers: as(owner),
      payload: {
        workspaceId: ws,
        code: 'good-code',
        redirectUri: 'http://localhost:5180/oauth/slack/callback',
      },
    });
    expect(ex.statusCode).toBe(200);
    expect(ex.json().connection).toMatchObject({
      kind: 'slack',
      method: 'oauth',
      label: 'Acme',
      hint: '…oken',
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/internal/oauth/slack/exchange',
          headers: as(owner),
          payload: { workspaceId: ws, code: 'bad', redirectUri: 'http://x.test/cb' },
        })
      ).statusCode,
    ).toBe(502);

    const repo = (await upsertRepo(h.db, { owner: 'team', name: 'app', workspaceId: ws }))!;
    const legacy = await upsertRepo(h.db, { owner: 'old', name: 'repo' });
    const serverSlack = new SlackClient('xoxb-server', SLACK);
    const resolve = (platformFallback: boolean) =>
      makeIntegrationResolver({
        db: h.db,
        secretsKey: KEY,
        fallback: { slack: serverSlack, clickup: null },
        platformFallback,
        slackApiBase: SLACK,
        clickupApiBase: CU,
      });
    const mine = await resolve(false)(repo);
    expect(mine.slack).not.toBe(serverSlack);
    expect((await mine.slack!.authTest()).team).toBe('Acme');
    expect(mine.clickup).toBeNull(); // no ClickUp connection and no platform fallback
    expect((await resolve(true)((await getRepo(h.db, repo.id))!)).clickup).toBeNull();
    expect((await resolve(false)(legacy)).slack).toBe(serverSlack); // legacy repos keep server tokens
    await createRun(h.db, {
      repoId: repo.id,
      branch: 'b',
      headSha: 's',
      trigger: 'manual',
      config: defaultConfig(),
    });
  });

  it('records connection changes in the audit log', async () => {
    const log = (await app.inject({ url: `/internal/workspaces/${ws}/audit`, headers: as(owner) })).json();
    expect(log.events.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['connection.save', 'connection.update', 'connection.oauth']),
    );
    expect(JSON.stringify(log)).not.toContain(GOOD_ANTHROPIC);
  });
});

describe('Phase 9.8 local CLI accounts', () => {
  it('links, re-checks, picks models and unlinks a CLI account without storing a secret', async () => {
    const checks: string[] = [];
    const local = await buildApp({
      env,
      db: h.db,
      logger: false,
      checkLocalCli: async (kind) => {
        checks.push(kind);
        return {
          ok: true,
          detail: `${kind} signed in`,
          account: 'Claude subscription',
          models: ['opus', 'sonnet'],
        };
      },
    });
    try {
      const lws = (
        await local.app.inject({
          method: 'POST',
          url: '/internal/workspaces',
          headers: as(owner),
          payload: { name: 'Local' },
        })
      ).json().id as string;
      const list = (
        await local.app.inject({ url: `/internal/workspaces/${lws}/connections`, headers: as(owner) })
      ).json();
      expect(list.localCli).toBe(true);
      expect(list.kinds.map((k: { kind: string }) => k.kind)).toEqual(
        expect.arrayContaining(['claude_cli', 'codex_cli', 'gh_cli']),
      );

      const link = await local.app.inject({
        method: 'PUT',
        url: `/internal/workspaces/${lws}/connections`,
        headers: as(owner),
        payload: { kind: 'claude_cli' },
      });
      expect(link.statusCode).toBe(200);
      const conn = link.json().connection;
      expect(conn).toMatchObject({
        kind: 'claude_cli',
        method: 'local',
        hint: 'local',
        label: 'Claude subscription',
      });
      expect(conn.meta.primary).toBe(true); // first AI connection becomes the default
      const cred = await resolveCredential(h.db, KEY, { workspaceId: lws, repoId: null, kind: 'ai' });
      expect(cred).toMatchObject({ kind: 'claude_cli', secret: 'local-cli-account' }); // nothing secret stored

      // Re-check and model choice behave like any other connection.
      const test = await local.app.inject({
        method: 'POST',
        url: `/internal/workspaces/${lws}/connections/${conn.id}/test`,
        headers: as(owner),
      });
      expect(test.json().check).toMatchObject({ ok: true });
      const patched = await local.app.inject({
        method: 'PATCH',
        url: `/internal/workspaces/${lws}/connections/${conn.id}`,
        headers: as(owner),
        payload: { executorModel: 'opus' },
      });
      expect(patched.json().connection.meta.executorModel).toBe('opus');
      // Members may not link or unlink.
      expect(
        (
          await local.app.inject({
            method: 'PUT',
            url: `/internal/workspaces/${lws}/connections`,
            headers: as(member),
            payload: { kind: 'codex_cli' },
          })
        ).statusCode,
      ).toBe(404); // not a member of this workspace at all
      const unlink = await local.app.inject({
        method: 'DELETE',
        url: `/internal/workspaces/${lws}/connections/${conn.id}`,
        headers: as(owner),
      });
      expect(unlink.statusCode).toBe(200);
      expect(await resolveCredential(h.db, KEY, { workspaceId: lws, repoId: null, kind: 'ai' })).toBeNull();
      expect(checks).toEqual(['claude_cli', 'claude_cli']);
    } finally {
      await local.app.close();
    }
  });

  it('refuses CLI accounts when the server disallows them, and still requires tokens for other kinds', async () => {
    const strict = await buildApp({
      env: { ...env, ALLOW_LOCAL_CLI_PROVIDERS: false },
      db: h.db,
      logger: false,
    });
    try {
      const list = (
        await strict.app.inject({ url: `/internal/workspaces/${ws}/connections`, headers: as(owner) })
      ).json();
      expect(list.localCli).toBe(false);
      expect(list.kinds.some((k: { local?: boolean }) => k.local)).toBe(false);
      const r = await strict.app.inject({
        method: 'PUT',
        url: `/internal/workspaces/${ws}/connections`,
        headers: as(owner),
        payload: { kind: 'gh_cli' },
      });
      expect(r.statusCode).toBe(403);
      const noSecret = await strict.app.inject({
        method: 'PUT',
        url: `/internal/workspaces/${ws}/connections`,
        headers: as(owner),
        payload: { kind: 'slack' },
      });
      expect(noSecret.statusCode).toBe(400);
    } finally {
      await strict.app.close();
    }
  });
});
