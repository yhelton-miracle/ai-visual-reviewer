import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { remote } from 'webdriverio';
import type { ClientMessage, FrameMeta, Platform } from '@air/shared';
import type {
  CheckKind,
  CheckOutcome,
  LiveFeed,
  LiveSink,
  RunSession,
  Surface,
  SurfaceAction,
  SurfaceElement,
} from '../surface/types.ts';
import {
  AppRefs,
  countRole,
  formatAppSnapshot,
  parseSource,
  visibleTexts,
  type AppElement,
} from './source.ts';
import {
  adb,
  apkPackage,
  bundleId,
  ensureAndroidDevice,
  ensureIosSimulator,
  freePort,
  startAppium,
  type AppiumServer,
} from './tooling.ts';

type Driver = WebdriverIO.Browser;
type InputMsg = Extract<ClientMessage, { type: 'input.mouse' | 'input.wheel' | 'input.key' }>;

export interface AppTarget {
  platform: Exclude<Platform, 'web'>;
  /** Built app to install (.apk / simulator .app / macOS .app); absent = already installed. */
  appPath?: string;
  appId?: string;
  device?: string;
  reversePorts: number[];
  resetBetweenScenarios: boolean;
}

export interface AppSessionOptions {
  target: AppTarget;
  artifactsDir?: string;
  logs: { console(level: string, text: string, url: string): void; system(text: string): void };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Longest side of screenshots sent to the model and the live view (device screens are tall). */
const SHOT_MAX = 1280;

async function toJpeg(
  pngBase64: string,
  quality: number,
): Promise<{ jpeg: Buffer; width: number; height: number }> {
  const img = sharp(Buffer.from(pngBase64, 'base64'));
  const out = await img
    .resize({ width: SHOT_MAX, height: SHOT_MAX, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer({ resolveWithObject: true });
  return { jpeg: out.data, width: out.info.width, height: out.info.height };
}

/**
 * One app run (Phase 10): a private Appium server, one WebDriver session on the device for the whole run,
 * the app relaunched (optionally cleared) for every scenario. Mirrors BrowserSession for the tool layer.
 */
export class AppSession implements RunSession {
  readonly platform: Exclude<Platform, 'web'>;
  private readonly opts: AppSessionOptions;
  private server: AppiumServer | null = null;
  driver: Driver | null = null;
  appId = '';
  device = '';
  private root = '';
  private current: AppSurface | null = null;
  private window: { width: number; height: number } = { width: 0, height: 0 };
  private logTimer: NodeJS.Timeout | null = null;
  private recording = false;

  constructor(opts: AppSessionOptions) {
    this.opts = opts;
    this.platform = opts.target.platform;
  }

  get currentSurface(): Surface | null {
    return this.current;
  }

  get screen() {
    return this.window;
  }

  async start(): Promise<void> {
    const t = this.opts.target;
    const log = (m: string) => this.opts.logs.system(m);
    this.root = this.opts.artifactsDir ?? (await mkdtemp(join(tmpdir(), 'air-app-')));
    await mkdir(this.root, { recursive: true });

    const caps: Record<string, unknown> = { 'appium:newCommandTimeout': 900 };
    if (t.platform === 'android') {
      this.device = await ensureAndroidDevice(t.device, log);
      for (const p of t.reversePorts) await adb(['-s', this.device, 'reverse', `tcp:${p}`, `tcp:${p}`]);
      if (t.reversePorts.length)
        log(`adb reverse ${t.reversePorts.join(', ')}: the app reaches this machine as localhost`);
      this.appId = t.appId ?? (t.appPath ? await apkPackage(t.appPath) : '');
      Object.assign(caps, {
        platformName: 'Android',
        'appium:automationName': 'UiAutomator2',
        'appium:udid': this.device,
        'appium:autoGrantPermissions': true,
        'appium:disableWindowAnimation': true,
        // Driver ports default to fixed numbers (8200, 8100, 9100, 10100) that other local tools use too.
        'appium:systemPort': await freePort(),
      });
    } else if (t.platform === 'ios') {
      this.device = await ensureIosSimulator(t.device, log);
      this.appId = t.appId ?? (t.appPath ? await bundleId(t.appPath) : '');
      Object.assign(caps, {
        platformName: 'iOS',
        'appium:automationName': 'XCUITest',
        'appium:udid': this.device,
        'appium:wdaLaunchTimeout': 240_000,
        'appium:wdaLocalPort': await freePort(),
        // Screen recording reads this MJPEG stream (default 9100).
        'appium:mjpegServerPort': await freePort(),
      });
    } else {
      this.device = 'this Mac';
      this.appId = t.appId ?? (t.appPath ? await bundleId(t.appPath) : '');
      Object.assign(caps, {
        platformName: 'mac',
        'appium:automationName': 'Mac2',
        'appium:systemPort': await freePort(),
        ...(t.appPath ? { 'appium:appPath': t.appPath } : {}),
        ...(this.appId ? { 'appium:bundleId': this.appId } : {}),
      });
    }
    if (!this.appId) throw new Error('target.appId is required when no built app is given');

    this.server = await startAppium(log);
    log(
      `starting the ${this.platform} automation session (the first iOS/macOS run builds WebDriverAgent, a few minutes)…`,
    );
    this.driver = await remote({
      hostname: '127.0.0.1',
      port: this.server.port,
      logLevel: 'silent',
      connectionRetryTimeout: 600_000,
      connectionRetryCount: 0,
      capabilities: caps as WebdriverIO.Capabilities,
    });
    if (t.appPath && this.platform !== 'macos') {
      log(`installing ${t.appPath.split('/').pop()}…`);
      await this.driver.execute(
        'mobile: installApp',
        this.platform === 'android' ? { appPath: t.appPath, replace: true } : { app: t.appPath },
      );
    }
    const rect = await this.driver.getWindowRect();
    this.window = { width: rect.width, height: rect.height };
    if (this.platform === 'android') this.pollLogcat();
  }

  /** Flutter/Android errors from logcat become console entries (like browser console errors). */
  private pollLogcat() {
    const d = this.driver!;
    this.logTimer = setInterval(() => {
      void d
        .getLogs('logcat')
        .then((entries) => {
          for (const e of entries as { level?: string; message?: string }[]) {
            const msg = e.message ?? '';
            if (/\b(E|F)\s+(flutter|AndroidRuntime)\b|\bE\/flutter\b|FATAL EXCEPTION/.test(msg))
              this.opts.logs.console('error', msg.slice(0, 2000), this.appId);
          }
        })
        .catch(() => undefined);
    }, 4000);
  }

  async relaunch(clear: boolean): Promise<void> {
    const d = this.driver!;
    const key = this.platform === 'android' ? 'appId' : 'bundleId';
    await d
      .execute(`${this.platform === 'macos' ? 'macos' : 'mobile'}: terminateApp`, { [key]: this.appId })
      .catch(() => undefined);
    if (clear && this.platform === 'android') await d.execute('mobile: clearApp', { appId: this.appId });
    if (clear && this.platform === 'ios')
      await d.execute('mobile: clearApp', { bundleId: this.appId }).catch(() => undefined);
    await d.execute(`${this.platform === 'macos' ? 'macos' : 'mobile'}: activateApp`, { [key]: this.appId });
    await sleep(1500);
  }

  private recordingWarned = false;

  async newScenario(key: string): Promise<Surface> {
    if (!this.driver) throw new Error('app session not started');
    const dir = join(this.root, key);
    await mkdir(dir, { recursive: true });
    await this.relaunch(this.opts.target.resetBetweenScenarios);
    this.recording = await this.driver
      .startRecordingScreen({
        timeLimit: 1800,
        videoSize: this.platform === 'android' ? '720x1600' : undefined,
      } as never)
      .then(() => true)
      .catch((e: unknown) => {
        // Evidence still has screenshots; say once why there is no video.
        if (!this.recordingWarned) {
          this.recordingWarned = true;
          this.opts.logs.system(
            `screen recording unavailable: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
          );
        }
        return false;
      });
    this.current = new AppSurface(this, dir);
    return this.current;
  }

  async closeScenario(s: Surface): Promise<{ tracePath: string | null; videoPath: string | null }> {
    if (!(s instanceof AppSurface)) throw new Error('not an app surface');
    if (this.current === s) this.current = null;
    let videoPath: string | null = null;
    if (this.recording && this.driver) {
      const b64 = await this.driver.stopRecordingScreen().catch((e: unknown) => {
        this.opts.logs.system(
          `screen recording failed: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
        );
        return '';
      });
      if (b64) {
        videoPath = join(s.dir, 'video.mp4');
        await writeFile(videoPath, Buffer.from(b64, 'base64'));
      }
      this.recording = false;
    }
    return { tracePath: null, videoPath };
  }

  live(sink: LiveSink): LiveFeed {
    return new AppLive(this, sink);
  }

  async screenshot(quality = 70) {
    if (!this.driver) return null;
    try {
      return await toJpeg(await this.driver.takeScreenshot(), quality);
    } catch {
      return null;
    }
  }

  async close(opts: { keepArtifacts?: boolean } = {}): Promise<void> {
    if (this.logTimer) clearInterval(this.logTimer);
    await this.driver?.deleteSession().catch(() => undefined);
    this.driver = null;
    if (this.platform === 'android')
      for (const p of this.opts.target.reversePorts)
        await adb(['-s', this.device, 'reverse', '--remove', `tcp:${p}`]).catch(() => undefined);
    await this.server?.stop();
    this.server = null;
    if (!opts.keepArtifacts && !this.opts.artifactsDir && this.root)
      await rm(this.root, { recursive: true, force: true });
  }
}

const XCUI_MODIFIERS: Record<string, number> = {
  shift: 1 << 1,
  ctrl: 1 << 2,
  control: 1 << 2,
  alt: 1 << 3,
  option: 1 << 3,
  cmd: 1 << 4,
  command: 1 << 4,
  meta: 1 << 4,
};
const XCUI_KEYS: Record<string, string> = {
  enter: '\n',
  return: '\n',
  tab: '\t',
  escape: '\u001b',
  backspace: '\b',
  delete: '\u007f',
  space: ' ',
};

/** The app screen of one scenario. */
export class AppSurface implements Surface {
  readonly platform: Platform;
  readonly dir: string;
  private readonly s: AppSession;
  private readonly refs = new AppRefs();
  private screenName = '';

  constructor(s: AppSession, dir: string) {
    this.s = s;
    this.platform = s.platform;
    this.dir = dir;
  }

  private get d(): Driver {
    if (!this.s.driver) throw new Error('app session closed');
    return this.s.driver;
  }

  private async source() {
    return parseSource(await this.d.getPageSource());
  }

  async snapshot(): Promise<string> {
    try {
      const root = await this.source();
      const gen = this.refs.next();
      let screen = this.s.appId;
      if (this.platform === 'android') {
        const act = await this.d.getCurrentActivity().catch(() => '');
        if (act) screen = `${this.s.appId}/${act.replace(/^.*\./, '.')}`;
      }
      this.screenName = screen;
      const kb = this.platform === 'macos' ? false : await this.d.isKeyboardShown().catch(() => false);
      const header = `Screen: ${screen}   Device: ${this.s.device}   [keyboard] ${kb ? 'shown' : 'hidden'}`;
      const snap = formatAppSnapshot(root, this.platform, gen, header, this.s.screen);
      this.refs.set(snap.elements);
      return snap.text;
    } catch (e) {
      return `(snapshot failed: ${(e as Error).message.split('\n')[0]})`;
    }
  }

  element(ref: string): SurfaceElement {
    return this.refs.element(ref);
  }

  private el(e: SurfaceElement): AppElement {
    return this.refs.element(e.ref);
  }

  async screenshot(quality = 70): Promise<Buffer | null> {
    return (await this.s.screenshot(quality))?.jpeg ?? null;
  }

  async highlight() {}
  async clearHighlight() {}

  async locatorFor(e: SurfaceElement): Promise<string | null> {
    return this.el(e).selector;
  }

  location(): string {
    return this.screenName || this.s.appId;
  }

  takeBlockedNavigation(): string | null {
    return null;
  }

  private async tapAt(x: number, y: number) {
    await this.d
      .action('pointer', { parameters: { pointerType: 'touch' } })
      .move({ x, y })
      .down()
      .pause(60)
      .up()
      .perform();
  }

  private async swipe(x1: number, y1: number, x2: number, y2: number) {
    await this.d
      .action('pointer', { parameters: { pointerType: 'touch' } })
      .move({ x: Math.round(x1), y: Math.round(y1) })
      .down()
      .pause(80)
      .move({ x: Math.round(x2), y: Math.round(y2), duration: 350 })
      .pause(80)
      .up()
      .perform();
  }

  async perform(a: SurfaceAction): Promise<void> {
    const d = this.d;
    switch (a.tool) {
      case 'navigate': {
        const p = a.path.trim();
        if (!p || p === '/' || p === this.s.appId) return this.s.relaunch(false);
        if (!/^[a-z][\w+.-]*:\/\//i.test(p))
          throw new Error(
            'apps have no paths: pass "/" to relaunch the app, or a deep link like "myapp://screen"',
          );
        const ext = this.platform === 'macos' ? 'macos' : 'mobile';
        await d.execute(
          `${ext}: deepLink`,
          this.platform === 'android'
            ? { url: p, package: this.s.appId }
            : { url: p, bundleId: this.s.appId },
        );
        return;
      }
      case 'click': {
        const e = this.el(a.el);
        if (this.platform === 'macos') return (await d.$(e.xpath)).click();
        return this.tapAt(e.x, e.y);
      }
      case 'fill': {
        const e = this.el(a.el);
        const field = await d.$(e.xpath);
        if (!(await field.isExisting()))
          throw new Error(`the field ${e.ref} is no longer on screen; snapshot again`);
        await field.click().catch(() => this.tapAt(e.x, e.y));
        await field.clearValue().catch(() => undefined);
        await field.setValue(a.value);
        if (this.platform !== 'macos') await d.hideKeyboard().catch(() => undefined);
        return;
      }
      case 'press_key':
        return this.pressKey(a.key);
      case 'scroll': {
        const horizontal = a.direction === 'left' || a.direction === 'right';
        // "down"/"right" reveal what is below/right, so the content (and the finger) moves up/left.
        const sign = a.direction === 'down' || a.direction === 'right' ? 1 : -1;
        if (this.platform === 'macos') {
          const target = a.el ? await d.$(this.el(a.el).xpath) : await d.$('//XCUIElementTypeWindow');
          const steps = -sign * Math.max(1, Math.round(a.amount / 40));
          await d.execute('macos: scroll', {
            elementId: await target.elementId,
            deltaX: horizontal ? steps : 0,
            deltaY: horizontal ? 0 : steps,
          });
          return;
        }
        const { width, height } = this.s.screen;
        const area = a.el ? this.el(a.el).rect : { x: 0, y: height * 0.1, width, height: height * 0.9 };
        const span = horizontal ? area.width : area.height;
        const dist = Math.min(span * 0.7, (a.amount / 800) * span * 0.5 + span * 0.2);
        const cx = area.x + area.width / 2;
        const cy = area.y + area.height / 2;
        return horizontal
          ? this.swipe(cx + (sign * dist) / 2, cy, cx - (sign * dist) / 2, cy)
          : this.swipe(cx, cy + (sign * dist) / 2, cx, cy - (sign * dist) / 2);
      }
      case 'select_option':
      case 'hover':
        throw new Error(`${a.tool} is not available in apps: tap the control, then the option`);
    }
  }

  private async pressKey(raw: string) {
    const d = this.d;
    const key = raw.trim().toLowerCase();
    if (this.platform === 'android') {
      const codes: Record<string, number> = {
        back: 4,
        home: 3,
        enter: 66,
        return: 66,
        tab: 61,
        escape: 111,
        delete: 67,
        backspace: 67,
        search: 84,
      };
      const code = codes[key];
      if (!code) throw new Error(`unknown Android key "${raw}" (try Back, Home, Enter)`);
      await d.execute('mobile: pressKey', { keycode: code });
      return;
    }
    if (this.platform === 'ios') {
      if (key === 'home') return void (await d.execute('mobile: pressButton', { name: 'home' }));
      if (key === 'back') throw new Error('iOS has no back key: tap the back button in the navigation bar');
      const ch = XCUI_KEYS[key];
      if (!ch) throw new Error(`unknown iOS key "${raw}" (try Enter, Home)`);
      return void (await d.keys([ch]));
    }
    const parts = key.split('+');
    const base = parts.pop()!;
    const modifierFlags = parts.reduce((m, p) => m | (XCUI_MODIFIERS[p] ?? 0), 0);
    const named = XCUI_KEYS[base];
    await d.execute('macos: keys', { keys: [{ key: named ?? base, modifierFlags }] });
  }

  async settle(afterTool: string): Promise<void> {
    await sleep(afterTool === 'navigate' ? 2000 : 900);
  }

  async waitForText(text: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      const texts = visibleTexts(await this.source().catch(() => null), this.platform);
      if (texts.some((t) => t.includes(text))) return true;
      await sleep(400);
    } while (Date.now() < deadline);
    return false;
  }

  wait(ms: number): Promise<void> {
    return sleep(ms);
  }

  async check(
    kind: CheckKind,
    input: { ref?: string; role?: string; name?: string; expected: string },
  ): Promise<CheckOutcome> {
    const { expected } = input;
    switch (kind) {
      case 'text_visible': {
        // A device has no "network idle" to settle on, and a tap that opens another app (a browser) takes
        // seconds to draw: give the text a short grace period before calling it missing.
        const deadline = Date.now() + 4000;
        let n: number;
        for (;;) {
          n = visibleTexts(await this.source(), this.platform).filter((t) => t.includes(expected)).length;
          if (n > 0 || Date.now() >= deadline) break;
          await sleep(500);
        }
        return {
          pass: n > 0,
          actual: n > 0 ? `visible (${n} match${n > 1 ? 'es' : ''})` : 'not visible',
          locator: null,
        };
      }
      case 'element_visible': {
        const e = this.refs.element(String(input.ref));
        const pass = await (await this.d.$(e.xpath)).isDisplayed().catch(() => false);
        return { pass, actual: pass ? 'visible' : 'hidden', locator: e.selector };
      }
      case 'element_value': {
        const e = this.refs.element(String(input.ref));
        const node = await this.d.$(e.xpath);
        const actual =
          this.platform === 'android'
            ? (await node.getText().catch(() => '')) ||
              (await node.getAttribute('content-desc').catch(() => '')) ||
              ''
            : (await node.getAttribute('value').catch(() => '')) ||
              (await node.getAttribute('label').catch(() => '')) ||
              '';
        return { pass: actual === expected || actual.includes(expected), actual, locator: e.selector };
      }
      case 'url_matches':
        throw new Error(
          'url_matches is not available in apps: check a text or element on the screen instead',
        );
      case 'element_count': {
        if (!input.role) throw new Error('element_count requires "role" (an element type from the snapshot)');
        const n = countRole(await this.source(), this.platform, input.role, input.name);
        return { pass: n === Number(expected), actual: String(n), locator: null };
      }
    }
  }

  invalidate() {
    this.refs.invalidate();
  }
}

/**
 * Live view for apps: screenshots polled while someone watches (Appium has no push screencast), takeover
 * clicks replayed as taps and drags as swipes, typed keys sent to the focused field.
 */
class AppLive implements LiveFeed {
  private readonly s: AppSession;
  private readonly sink: LiveSink;
  private watching = false;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastMeta = '';
  private down: { x: number; y: number; at: number } | null = null;
  private disposed = false;

  constructor(s: AppSession, sink: LiveSink) {
    this.s = s;
    this.sink = sink;
  }

  setWatching(watching: boolean) {
    this.watching = watching;
    if (watching && !this.timer) this.timer = setInterval(() => void this.tick(), 700);
    if (!watching && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick() {
    if (this.busy || this.disposed || !this.s.driver) return;
    this.busy = true;
    try {
      const shot = await this.s.screenshot(55);
      if (!shot) return;
      const { width, height } = this.s.screen;
      const meta: FrameMeta = {
        deviceWidth: width || shot.width,
        deviceHeight: height || shot.height,
        pageScaleFactor: 1,
        offsetTop: 0,
      };
      const key = JSON.stringify(meta);
      if (key !== this.lastMeta) {
        this.lastMeta = key;
        this.sink.meta(meta);
      }
      this.sink.frame(shot.jpeg);
    } finally {
      this.busy = false;
    }
  }

  async input(msg: InputMsg): Promise<void> {
    const d = this.s.driver;
    if (!d) return;
    if (msg.type === 'input.mouse') {
      if (msg.kind === 'down') this.down = { x: msg.x, y: msg.y, at: Date.now() };
      if (msg.kind !== 'up' || !this.down) return;
      const from = this.down;
      this.down = null;
      const moved = Math.hypot(msg.x - from.x, msg.y - from.y) > 12;
      const pointerType = this.s.platform === 'macos' ? 'mouse' : 'touch';
      const a = d
        .action('pointer', { parameters: { pointerType } })
        .move({ x: Math.round(from.x), y: Math.round(from.y) })
        .down();
      if (moved)
        a.move({ x: Math.round(msg.x), y: Math.round(msg.y), duration: Math.min(800, Date.now() - from.at) });
      await a
        .up()
        .perform()
        .catch(() => undefined);
      return;
    }
    if (msg.type === 'input.wheel') {
      if (this.s.platform === 'macos') return;
      const { height } = this.s.screen;
      const dy = Math.max(-height * 0.4, Math.min(height * 0.4, -msg.deltaY));
      await d
        .action('pointer', { parameters: { pointerType: 'touch' } })
        .move({ x: Math.round(msg.x), y: Math.round(msg.y) })
        .down()
        .move({ x: Math.round(msg.x), y: Math.round(msg.y + dy), duration: 250 })
        .up()
        .perform()
        .catch(() => undefined);
      return;
    }
    if (msg.kind === 'down') {
      const text = msg.text ?? (msg.key === 'Enter' ? '\n' : msg.key === 'Backspace' ? '\b' : '');
      if (text) await d.keys([text]).catch(() => undefined);
    }
  }

  async dispose() {
    this.disposed = true;
    this.setWatching(false);
  }
}
