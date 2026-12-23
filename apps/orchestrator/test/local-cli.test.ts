import { describe, expect, it } from 'vitest';
import { checkLocalCli } from '../src/connections/local-cli.ts';

const fake = (out: Record<string, string | Error>) => async (cmd: string, args: string[]) => {
  const r = out[`${cmd} ${args.join(' ')}`];
  if (r instanceof Error) throw r;
  if (r === undefined) throw new Error(`unexpected ${cmd}`);
  return r;
};

describe('checkLocalCli', () => {
  it('reports Claude Code sign-in without keeping the email or org', async () => {
    const r = await checkLocalCli(
      'claude_cli',
      fake({
        'claude auth status': JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          email: 'me@example.com',
          orgName: 'Acme',
        }),
      }),
    );
    expect(r).toMatchObject({ ok: true, account: 'Claude subscription' });
    expect(JSON.stringify(r)).not.toMatch(/example\.com|Acme/);
    expect(r.models).toContain('sonnet');
  });

  it('detects signed-out and missing CLIs', async () => {
    expect(
      await checkLocalCli('claude_cli', fake({ 'claude auth status': '{"loggedIn":false}' })),
    ).toMatchObject({
      ok: false,
      detail: expect.stringContaining('claude auth login'),
    });
    expect(
      await checkLocalCli('codex_cli', fake({ 'codex login status': new Error('spawn codex ENOENT') })),
    ).toMatchObject({
      ok: false,
      detail: expect.stringContaining('not installed'),
    });
    expect(
      await checkLocalCli('codex_cli', fake({ 'codex login status': 'Logged in using ChatGPT' })),
    ).toMatchObject({
      ok: true,
      account: 'ChatGPT plan',
    });
    expect(await checkLocalCli('gh_cli', fake({ 'gh api user --jq .login': 'octocat\n' }))).toMatchObject({
      ok: true,
      account: 'octocat',
    });
  });
});
