import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export class GitError extends Error {}

/** Runs git without a shell. `auth` is passed as an extra HTTP header, never in a URL or argv log. */
export async function git(
  cwd: string,
  args: string[],
  opts: { auth?: string; maxBuffer?: number } = {},
): Promise<string> {
  const pre = opts.auth ? ['-c', `http.extraHeader=Authorization: Basic ${opts.auth}`] : [];
  try {
    const { stdout } = await exec('git', [...pre, ...args], {
      cwd,
      maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', LC_ALL: 'C' },
    });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    const msg = (err.stderr || err.message).replace(/Authorization: Basic \S+/g, 'Authorization: Basic ***');
    throw new GitError(`git ${args[0]} failed: ${msg.trim()}`);
  }
}
