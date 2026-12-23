import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { NetGuard } from '../src/browser/net-guard.ts';
import { runSetupScript } from '../src/browser/session.ts';

const fixture = (f: string) => fileURLToPath(new URL(`./fixtures-safety/${f}`, import.meta.url));

describe('NetGuard', () => {
  const dns: Record<string, string[]> = { 'public.test': ['76.76.21.21'], 'evil.test': ['169.254.169.254'] };
  const g = new NetGuard(async (h) => {
    const a = dns[h];
    if (!a) throw new Error('ENOTFOUND');
    return a;
  });

  it('allows public hosts and non-network schemes, blocks private and metadata hosts', async () => {
    expect(await g.allows('https://public.test/app')).toBe(true);
    expect(await g.allows('data:text/plain,hi')).toBe(true);
    expect(await g.allows('blob:https://public.test/x')).toBe(true);
    expect(await g.allows('http://evil.test/latest/meta-data')).toBe(false);
    expect(await g.allows('http://169.254.169.254/')).toBe(false);
    expect(await g.allows('http://localhost:5432')).toBe(false);
    expect(await g.allows('ws://[::1]:9000')).toBe(false);
    expect(await g.allows('http://10.0.0.8/admin')).toBe(false);
  });

  it('aborts in-page fetches to private addresses in a real browser', async () => {
    const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext();
      const blocked: string[] = [];
      await new NetGuard().install(ctx, (u) => blocked.push(u));
      const page = await ctx.newPage();
      await page.setContent('<p>hi</p>');
      const r = await page.evaluate(() =>
        fetch('http://127.0.0.1:9/').then(
          () => 'reached',
          () => 'failed',
        ),
      );
      expect(r).toBe('failed');
      expect(blocked).toEqual(['http://127.0.0.1:9/']);
    } finally {
      await browser.close();
    }
  });
});

describe('auth setup script isolation', () => {
  let server: Server;
  let url = '';
  let dir = '';
  beforeAll(async () => {
    server = createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<h1>app</h1>'));
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const a = server.address();
    url = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
    dir = await mkdtemp(join(tmpdir(), 'air-safety-'));
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('runs in a child process without the worker env and returns its storageState', async () => {
    process.env.AIR_TEST_PARENT_SECRET = 'do-not-leak';
    try {
      const state = await runSetupScript({
        setupPath: fixture('env-probe.setup.ts'),
        previewUrl: url,
        headless: true,
        secrets: { PROBE: 'ok-from-stdin' },
        guard: false,
        workDir: dir,
      });
      const ls = state.origins.find((o) => o.origin === url)?.localStorage ?? [];
      expect(ls).toContainEqual({ name: 'probe', value: 'ok-from-stdin' });
    } finally {
      delete process.env.AIR_TEST_PARENT_SECRET;
    }
  }, 60_000);

  it('reports the script error from the child', async () => {
    await expect(
      runSetupScript({
        setupPath: fixture('missing.setup.ts'),
        previewUrl: url,
        headless: true,
        secrets: {},
        guard: false,
        workDir: dir,
      }),
    ).rejects.toThrow(/auth setup script failed/);
  }, 60_000);
});
