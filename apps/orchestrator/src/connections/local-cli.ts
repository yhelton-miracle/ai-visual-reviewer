// Phase 9.8: "Test" for connections that use a CLI account signed in on this machine. Only the sign-in
// state is checked (no model call). Personal details (email, org) are not kept: workspace members see the
// connection, so only the kind of account is shown.
import { execCli, type ExecFn } from '@air/github';
import type { LocalCliKind } from '@air/shared';
import type { CheckResult } from './checks.ts';

const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

export async function checkLocalCli(kind: LocalCliKind, exec: ExecFn = execCli): Promise<CheckResult> {
  try {
    switch (kind) {
      case 'claude_cli': {
        const raw = await exec('claude', ['auth', 'status']);
        const s = JSON.parse(raw) as { loggedIn?: boolean; authMethod?: string };
        if (!s.loggedIn)
          return { ok: false, detail: 'Claude Code is not signed in. Run `claude auth login`.' };
        const plan = s.authMethod === 'claude.ai' ? 'Claude subscription' : (s.authMethod ?? 'signed in');
        return {
          ok: true,
          detail: `Claude Code is signed in (${plan}).`,
          account: plan,
          models: CLAUDE_MODELS,
        };
      }
      case 'codex_cli': {
        // `codex login status` prints e.g. "Logged in using ChatGPT" (exit 0) or fails when signed out.
        const out = (await exec('codex', ['login', 'status'])).trim();
        if (!/logged in/i.test(out))
          return { ok: false, detail: 'Codex is not signed in. Run `codex login`.' };
        const plan = /chatgpt/i.test(out) ? 'ChatGPT plan' : 'signed in';
        return { ok: true, detail: `Codex CLI is signed in (${plan}).`, account: plan };
      }
      case 'gh_cli': {
        const login = (await exec('gh', ['api', 'user', '--jq', '.login'])).trim();
        if (!login) return { ok: false, detail: 'gh is not signed in. Run `gh auth login`.' };
        return { ok: true, detail: `GitHub CLI is signed in as @${login}.`, account: login };
      }
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      detail: /ENOENT|not found/i.test(m)
        ? `The ${kind.replace('_cli', '')} CLI is not installed on this machine.`
        : m,
    };
  }
}
