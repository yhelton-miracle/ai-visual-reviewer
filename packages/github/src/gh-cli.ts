// Phase 9.8: the GitHub CLI's signed-in account as a git credential. The token is read from `gh auth token`
// when needed (cached for a few minutes) and never stored in the database.
import { execFile } from 'node:child_process';
import { cliEnv } from '@air/shared';

let cached: { token: string; at: number } | null = null;
const TTL_MS = 5 * 60_000;

export type ExecFn = (cmd: string, args: string[]) => Promise<string>;

export const execCli: ExecFn = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(
      cmd,
      args,
      { env: cliEnv(process.env), timeout: 15_000, maxBuffer: 1 << 20 },
      (err, stdout, stderr) =>
        // Some CLIs (e.g. `codex login status`) print their answer to stderr on success: use it when stdout is empty.
        err
          ? reject(new Error((stderr || err.message).trim().slice(0, 500)))
          : resolve(stdout.trim() ? stdout : stderr),
    ),
  );

export async function ghCliToken(exec: ExecFn = execCli): Promise<string> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.token;
  const token = (await exec('gh', ['auth', 'token'])).trim();
  if (!token) throw new Error('gh is not signed in (run `gh auth login`)');
  cached = { token, at: Date.now() };
  return token;
}

/** Tests: forget the cached token. */
export function resetGhCliToken() {
  cached = null;
}
