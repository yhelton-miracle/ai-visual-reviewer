// Phase 9.6: child-process entry that runs a repository's `auth.setupScript`. The script is repository code,
// so it never runs inside the worker process (which holds DATABASE_URL, SECRETS_ENCRYPTION_KEY, …). The parent
// starts this file with a minimal environment, sends the job on stdin and reads back the storageState file.
//
// Input (stdin, JSON): { setupPath, previewUrl, headless, secrets, outFile, guard }
// Output: exit 0 and storageState JSON written to outFile; on failure exit 1 with the reason on stderr.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright';
import { NetGuard } from './net-guard.ts';
import { settle } from './settle.ts';
import { VIEWPORT } from './viewport.ts';

interface Job {
  setupPath: string;
  previewUrl: string;
  headless: boolean;
  secrets: Record<string, string>;
  outFile: string;
  /** Apply the private-network guard (same rule as scenario contexts). */
  guard: boolean;
  executablePath?: string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const job = JSON.parse(await readStdin()) as Job;
  const browser = await chromium.launch({
    headless: job.headless,
    args: ['--disable-dev-shm-usage'],
    ...(job.executablePath ? { executablePath: job.executablePath } : {}),
  });
  try {
    const ctx = await browser.newContext({ viewport: VIEWPORT, baseURL: job.previewUrl });
    if (job.guard) await new NetGuard().install(ctx);
    const page = await ctx.newPage();
    await page
      .goto(job.previewUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      .catch(() => undefined);
    await settle(page, 8000);
    const mod = (await import(pathToFileURL(job.setupPath).href)) as { default?: unknown };
    if (typeof mod.default !== 'function')
      throw new Error('the auth setup script must export a default function');
    await (mod.default as (p: Page, s: Record<string, string>) => Promise<void>)(page, job.secrets);
    await writeFile(job.outFile, JSON.stringify(await ctx.storageState()));
  } finally {
    await browser.close();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    process.stderr.write(String(e instanceof Error ? e.message : e).slice(0, 2000));
    process.exit(1);
  },
);
