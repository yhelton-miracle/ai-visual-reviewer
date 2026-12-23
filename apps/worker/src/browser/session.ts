import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { settle } from './settle.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { originAllowed } from '@air/shared';
import { installOverlayScript } from './overlay.ts';
import { RefTracker } from './snapshot.ts';

export const VIEWPORT = { width: 1280, height: 800 } as const;

export interface BrowserLogSink {
  console(level: string, text: string, url: string): void;
  network(method: string, url: string, status: number | null, failure?: string): void;
}

export interface SessionOptions {
  headless: boolean;
  previewUrl: string;
  allowedOrigins: string[];
  logs: BrowserLogSink;
  /** Optional auth setup script (repo code; only for trusted repos, §5.25). */
  setupScriptPath?: string;
  secrets?: Map<string, string>;
  artifactsDir?: string;
}

export interface ScenarioPage {
  context: BrowserContext;
  page: Page;
  refs: RefTracker;
  dir: string;
  /** Last blocked navigation (surfaced as a tool error). */
  blockedNavigation: string | null;
}

/**
 * One browser per run, one BrowserContext per scenario (video + trace), shared storageState from the
 * optional auth setup (§5.1).
 */
export class BrowserSession {
  private browser: Browser | null = null;
  private storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  private root = '';
  readonly previewOrigin: string;
  private readonly opts: SessionOptions;
  private pageListeners = new Set<(sp: ScenarioPage | null) => void>();
  /** The scenario page currently driven by the agent (null between scenarios). */
  current: ScenarioPage | null = null;

  /** Subscribe to page changes (screencast/takeover re-attach). Returns an unsubscribe function. */
  onPage(cb: (sp: ScenarioPage | null) => void): () => void {
    this.pageListeners.add(cb);
    return () => this.pageListeners.delete(cb);
  }

  private setCurrent(sp: ScenarioPage | null) {
    this.current = sp;
    for (const cb of this.pageListeners) {
      try {
        cb(sp);
      } catch {}
    }
  }

  constructor(opts: SessionOptions) {
    this.opts = opts;
    this.previewOrigin = new URL(opts.previewUrl).origin;
  }

  get allowed(): string[] {
    return [this.previewOrigin, ...this.opts.allowedOrigins];
  }

  async start(): Promise<void> {
    this.root = this.opts.artifactsDir ?? (await mkdtemp(join(tmpdir(), 'air-run-')));
    await mkdir(this.root, { recursive: true });
    this.browser = await chromium.launch({ headless: this.opts.headless, args: ['--disable-dev-shm-usage'] });
    await this.prime(this.opts.setupScriptPath);
  }

  /**
   * Visits the preview URL exactly as given once (so query flags/cookies apply to the whole run), then runs
   * the optional auth setup script, and keeps the resulting storageState for every scenario context.
   */
  private async prime(setupPath: string | undefined): Promise<void> {
    const ctx = await this.browser!.newContext({ viewport: VIEWPORT, baseURL: this.opts.previewUrl });
    try {
      const page = await ctx.newPage();
      await page
        .goto(this.opts.previewUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
        .catch(() => undefined);
      await settle(page, 8000);
      if (!setupPath) {
        this.storageState = await ctx.storageState();
        return;
      }
      const path = setupPath;
      const mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
      if (typeof mod.default !== 'function')
        throw new Error(`auth setup script ${path} must export a default function`);
      await (mod.default as (p: Page, s: Record<string, string>) => Promise<void>)(
        page,
        Object.fromEntries(this.opts.secrets ?? new Map()),
      );
      this.storageState = await ctx.storageState();
    } finally {
      await ctx.close();
    }
  }

  /** The primed storageState (cookies + origins), e.g. for a Playwright Test `use.storageState` file. */
  primedStorageState() {
    return this.storageState;
  }

  async newScenarioPage(scenarioKey: string): Promise<ScenarioPage> {
    if (!this.browser) throw new Error('browser not started');
    const dir = join(this.root, scenarioKey);
    await mkdir(dir, { recursive: true });
    const context = await this.browser.newContext({
      viewport: VIEWPORT,
      baseURL: this.opts.previewUrl,
      recordVideo: { dir, size: VIEWPORT },
      ...(this.storageState ? { storageState: this.storageState } : {}),
    });
    await installOverlayScript(context);
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });

    const sp: ScenarioPage = {
      context,
      page: await context.newPage(),
      refs: new RefTracker(),
      dir,
      blockedNavigation: null,
    };
    const allowed = this.allowed;

    // Navigation guard: main-frame navigations to non-allowlisted origins are aborted.
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (req.isNavigationRequest() && req.frame().parentFrame() === null) {
        let origin = '';
        try {
          origin = new URL(req.url()).origin;
        } catch {}
        if (!origin.startsWith('http') || !originAllowed(origin, allowed)) {
          sp.blockedNavigation = req.url();
          this.opts.logs.network(req.method(), req.url(), null, 'navigation blocked: origin not allowed');
          return route.abort('blockedbyclient');
        }
      }
      return route.fallback();
    });

    const page = sp.page;
    page.on('console', (m) => {
      const t = m.type();
      if (t === 'error' || t === 'warning')
        this.opts.logs.console(t, m.text().slice(0, 2000), m.location().url ?? '');
    });
    page.on('pageerror', (e) =>
      this.opts.logs.console('error', String(e.message).slice(0, 2000), page.url()),
    );
    page.on('response', (r) => {
      if (r.status() >= 400) this.opts.logs.network(r.request().method(), r.url(), r.status());
    });
    page.on('requestfailed', (r) => {
      const f = r.failure()?.errorText ?? 'failed';
      if (f.includes('blockedbyclient')) return; // already reported by the guard
      this.opts.logs.network(r.method(), r.url(), null, f);
    });
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) sp.refs.invalidate();
    });
    // Native dialogs (alert/confirm) would hang the page; accept and log them.
    page.on('dialog', (d) => {
      this.opts.logs.console('info', `dialog(${d.type()}): ${d.message()}`, page.url());
      void d.accept().catch(() => undefined);
    });
    this.setCurrent(sp);
    return sp;
  }

  /** Stops tracing and closes the context. Returns trace and video paths. */
  async closeScenarioPage(sp: ScenarioPage): Promise<{ tracePath: string | null; videoPath: string | null }> {
    if (this.current === sp) this.setCurrent(null);
    const tracePath = join(sp.dir, 'trace.zip');
    let traceOk = true;
    await sp.context.tracing.stop({ path: tracePath }).catch(() => {
      traceOk = false;
    });
    const video = sp.page.video();
    await sp.context.close().catch(() => undefined);
    const videoPath = video ? await video.path().catch(() => null) : null;
    return { tracePath: traceOk ? tracePath : null, videoPath };
  }

  async close(opts: { keepArtifacts?: boolean } = {}): Promise<void> {
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
    if (!opts.keepArtifacts && !this.opts.artifactsDir && this.root)
      await rm(this.root, { recursive: true, force: true });
  }
}
