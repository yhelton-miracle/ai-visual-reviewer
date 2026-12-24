import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { androidSdk, javaHome } from './tooling.ts';

/**
 * Runs `target.build` in the checkout (Phase 10). Repo code: only for trusted repositories. The command
 * gets the developer tool paths but none of the worker's own secrets (database, keys, tokens).
 */
export async function buildApp(o: {
  command: string;
  cwd: string;
  log: (line: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<void> {
  // CI=true, not 1: some CLIs (Tauri) accept only true/false.
  const env: NodeJS.ProcessEnv = {
    HOME: process.env.HOME ?? homedir(),
    ANDROID_HOME: androidSdk(),
    CI: 'true',
  };
  for (const k of [
    'PATH',
    'LANG',
    'LC_ALL',
    'TZ',
    'USER',
    'SHELL',
    'TMPDIR',
    'DEVELOPER_DIR',
    'FVM_CACHE_PATH',
    'PUB_CACHE',
  ])
    if (process.env[k]) env[k] = process.env[k];
  const jh = javaHome();
  if (jh) env.JAVA_HOME = jh;
  const child = spawn('/bin/sh', ['-c', o.command], { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const tail: string[] = [];
  let shown = 0;
  const onLine = (line: string) => {
    const l = line.trimEnd();
    if (!l) return;
    tail.push(l);
    if (tail.length > 40) tail.shift();
    // Keep the live log readable: the first lines, then only progress-looking ones.
    if (shown < 60 || /✓|built|error|fail|warning|running|resolving|compiling|assembl/i.test(l)) {
      shown += 1;
      o.log(`build: ${l.slice(0, 300)}`);
    }
  };
  for (const stream of [child.stdout, child.stderr]) {
    let buf = '';
    stream.on('data', (b: Buffer) => {
      buf += b.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      lines.forEach(onLine);
    });
  }
  const kill = () => child.kill('SIGTERM');
  o.signal?.addEventListener('abort', kill, { once: true });
  const timer = setTimeout(kill, o.timeoutMs ?? 45 * 60_000);
  const code = await new Promise<number | null>((r) => child.on('close', r));
  clearTimeout(timer);
  o.signal?.removeEventListener('abort', kill);
  if (code !== 0)
    throw new Error(
      `the app build failed (${code === null ? 'stopped' : `exit ${code}`}):\n${tail.slice(-12).join('\n')}`,
    );
}
