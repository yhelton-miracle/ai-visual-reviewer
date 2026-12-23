import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserSession } from '../browser/session.ts';
import type { GeneratedSpec } from './codegen.ts';
import type { NetGuard } from '../browser/net-guard.ts';

/** Scratch root inside the worker package, so generated specs resolve `@playwright/test` from here. */
const SCRATCH = join(dirname(fileURLToPath(import.meta.url)), '../../.specgen');
const require = createRequire(import.meta.url);

export interface VerifyOptions {
  previewUrl: string;
  /** Auth setup script used during the run (trusted repos only, §5.25). */
  setupScriptPath?: string;
  /** Repo secrets: given to the child process env only (`process.env.NAME` in specs). */
  secrets?: Map<string, string>;
  allowedOrigins?: string[];
  timeoutMs?: number;
  netGuard?: NetGuard;
}

export interface SpecVerdict {
  planScenarioId: string;
  passed: boolean;
  output: string;
}

interface JsonSpec {
  title: string;
  ok: boolean;
  tests: { results: { status: string; errors?: { message?: string }[] }[] }[];
}
interface JsonSuite {
  file?: string;
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}
interface JsonReport {
  suites?: JsonSuite[];
  errors?: { message?: string }[];
}

function collect(s: JsonSuite, out: Map<string, { ok: boolean; msg: string }>) {
  for (const spec of s.specs ?? []) {
    const msgs = spec.tests
      .flatMap((t) => t.results.flatMap((r) => (r.errors ?? []).map((e) => e.message ?? '')))
      .filter(Boolean);
    out.set(s.file ?? spec.title, { ok: spec.ok, msg: msgs.join('\n') });
  }
  for (const c of s.suites ?? []) collect(c, out);
}
// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

/**
 * Runs the generated specs headless against the preview with Playwright Test (§Phase 7 "Verify"). The
 * preview is primed exactly like a run (query flags + auth setup) and the resulting storageState is
 * handed to the tests, so `?bug=1` style flags and logins carry over.
 */
export async function verifySpecs(specs: GeneratedSpec[], o: VerifyOptions): Promise<SpecVerdict[]> {
  if (specs.length === 0) return [];
  await mkdir(SCRATCH, { recursive: true });
  const dir = await mkdtemp(join(SCRATCH, 'v-'));
  const session = new BrowserSession({
    headless: true,
    previewUrl: o.previewUrl,
    allowedOrigins: o.allowedOrigins ?? [],
    logs: { console() {}, network() {} },
    ...(o.setupScriptPath ? { setupScriptPath: o.setupScriptPath } : {}),
    ...(o.secrets ? { secrets: o.secrets } : {}),
    ...(o.netGuard ? { netGuard: o.netGuard } : {}),
    artifactsDir: join(dir, 'prime'),
  });
  try {
    await session.start();
    await writeFile(join(dir, 'state.json'), JSON.stringify(session.primedStorageState() ?? {}));
    await session.close();

    // File names keep plan order (Playwright runs files alphabetically with one worker).
    const files = specs.map((s, i) => ({
      s,
      file: `${String(i).padStart(3, '0')}-${s.path.split('/').pop()}`,
    }));
    for (const f of files) await writeFile(join(dir, f.file), f.s.code);
    const config = {
      testDir: dir,
      testMatch: '*.spec.ts',
      workers: 1,
      fullyParallel: false,
      retries: 0,
      timeout: 30_000,
      expect: { timeout: 5_000 },
      reporter: [['json', { outputFile: join(dir, 'report.json') }]],
      outputDir: join(dir, 'out'),
      use: {
        baseURL: o.previewUrl,
        storageState: join(dir, 'state.json'),
        headless: true,
        viewport: { width: 1280, height: 800 },
      },
    };
    await writeFile(
      join(dir, 'playwright.config.mjs'),
      `export default ${JSON.stringify(config, null, 2)};\n`,
    );

    const cli = require.resolve('@playwright/test/cli');
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      ...(process.env.PLAYWRIGHT_BROWSERS_PATH
        ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
        : {}),
      FORCE_COLOR: '0',
      ...Object.fromEntries(o.secrets ?? new Map()),
    };
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, 'test', '-c', join(dir, 'playwright.config.mjs')], {
        cwd: dir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (b: Buffer) => (out += b.toString()));
      child.stderr.on('data', (b: Buffer) => (out += b.toString()));
      const t = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? 10 * 60_000);
      child.on('error', reject);
      child.on('close', () => {
        clearTimeout(t);
        resolve(out);
      });
    });

    let report: JsonReport = {};
    try {
      report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as JsonReport;
    } catch {
      /* the run crashed before reporting: every spec fails with the raw output */
    }
    const byFile = new Map<string, { ok: boolean; msg: string }>();
    for (const s of report.suites ?? []) collect(s, byFile);
    const global = (report.errors ?? []).map((e) => e.message ?? '').join('\n');
    return files.map(({ s, file }) => {
      const r = byFile.get(file);
      const output = stripAnsi(r ? r.msg : global || stdout).slice(0, 8000);
      return { planScenarioId: s.planScenarioId, passed: r?.ok === true, output: r?.ok ? 'passed' : output };
    });
  } finally {
    await session.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
