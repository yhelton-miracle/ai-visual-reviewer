import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

const WORKER = fileURLToPath(new URL('../../worker', import.meta.url));

/** Starts a dashboard-mode worker on the demo plan; resolves with its run id. */
export async function startDevRun(
  extra: string[] = [],
  opts: { guided?: boolean; speed?: number; url?: string } = {},
): Promise<{ runId: string; proc: ChildProcess; output: () => string }> {
  const proc = spawn(
    'node',
    [
      '--env-file=../../.env',
      'src/dev-run.ts',
      '--url',
      opts.url ?? 'http://localhost:5174',
      '--plan',
      'fixtures/demo-plan.json',
      '--scripted',
      'fixtures/demo-script.json',
      '--setup',
      'fixtures/demo-auth.setup.ts',
      '--secret',
      'TEST_USER_EMAIL=demo@example.com',
      '--secret',
      'TEST_USER_PASSWORD=demo1234',
      ...(opts.guided ? [] : ['--continuous']),
      '--speed',
      String(opts.speed ?? 0),
      ...extra,
    ],
    { cwd: WORKER, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  proc.stdout!.on('data', (d) => (out += String(d)));
  proc.stderr!.on('data', (d) => (out += String(d)));
  const runId = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`dev-run did not start:\n${out}`)), 30_000);
    const check = () => {
      const m = /connected to hub/.test(out) && /run ([0-9a-f-]{36})/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(m[1]!);
      } else setTimeout(check, 100);
    };
    check();
  });
  return { runId, proc, output: () => out };
}

export async function devLogin(page: Page) {
  await page.goto('/login');
  await page.getByTestId('dev-login').click();
  await page.waitForURL('/');
}

export const mode = (page: Page) => page.getByTestId('mode-badge');
export async function expectMode(page: Page, m: string) {
  await expect(mode(page)).toHaveAttribute('data-mode', m);
}
