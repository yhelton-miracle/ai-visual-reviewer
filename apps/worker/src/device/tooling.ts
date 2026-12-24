import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Phase 10: the local tools an app run needs (Android SDK, Xcode's simctl, Appium). */

export function run(cmd: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: opts.timeoutMs ?? 60_000, maxBuffer: 32 * 1024 * 1024, env: opts.env ?? process.env },
      (err, stdout, stderr) => {
        if (err)
          reject(new Error(`${cmd} ${args.join(' ')}: ${(stderr || err.message).trim().slice(0, 500)}`));
        else resolve(stdout);
      },
    );
  });
}

export function androidSdk(): string {
  return process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), 'Library/Android/sdk');
}

export function javaHome(): string | undefined {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME;
  return [
    '/opt/homebrew/opt/openjdk@17',
    '/opt/homebrew/opt/openjdk',
    '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
  ].find((p) => existsSync(p));
}

/** Environment for Appium and the SDK tools: JAVA_HOME and ANDROID_HOME filled in when missing. */
export function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ANDROID_HOME: androidSdk() };
  const jh = javaHome();
  if (jh) env.JAVA_HOME = jh;
  return env;
}

const adbPath = () => join(androidSdk(), 'platform-tools', 'adb');
export const adb = (args: string[], timeoutMs?: number) =>
  run(adbPath(), args, { ...(timeoutMs ? { timeoutMs } : {}) });

async function onlineSerials(): Promise<string[]> {
  const out = await adb(['devices']);
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[1] === 'device')
    .map((p) => p[0]!);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A running Android device: the serial if it is online, else the AVD of that name (or the first AVD)
 * is booted. Returns the serial.
 */
export async function ensureAndroidDevice(
  device: string | undefined,
  log: (m: string) => void,
): Promise<string> {
  const online = await onlineSerials();
  if (device && online.includes(device)) return device;
  if (!device && online.length) return online[0]!;
  const emulator = join(androidSdk(), 'emulator', 'emulator');
  const avds = (await run(emulator, ['-list-avds']))
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const avd = device && avds.includes(device) ? device : !device ? avds[0] : undefined;
  if (!avd)
    throw new Error(
      `Android device "${device}" is neither running nor an AVD (AVDs: ${avds.join(', ') || 'none'})`,
    );
  log(`booting the Android emulator ${avd}…`);
  const child = spawn(emulator, ['-avd', avd, '-no-boot-anim', '-no-snapshot-save'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    await sleep(3000);
    for (const s of await onlineSerials().catch(() => [])) {
      if (online.includes(s)) continue;
      const booted = (await adb(['-s', s, 'shell', 'getprop', 'sys.boot_completed']).catch(() => '')).trim();
      if (booted === '1') return s;
    }
  }
  throw new Error(`the Android emulator ${avd} did not finish booting within 4 minutes`);
}

interface SimDevice {
  udid: string;
  name: string;
  state: string;
  isAvailable: boolean;
}

/** A booted iOS simulator (by name or UDID, else the booted one, else the newest iPhone). Returns the UDID. */
export async function ensureIosSimulator(
  device: string | undefined,
  log: (m: string) => void,
): Promise<string> {
  const json = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])) as {
    devices: Record<string, SimDevice[]>;
  };
  const runtimes = Object.entries(json.devices).filter(([k]) => k.includes('iOS'));
  const all = runtimes.flatMap(([, ds]) => ds).filter((d) => d.isAvailable);
  const pick = device
    ? all.find((d) => d.udid === device || d.name === device)
    : (all.find((d) => d.state === 'Booted') ??
      runtimes
        .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
        .flatMap(([, ds]) => ds)
        .find((d) => d.isAvailable && d.name.startsWith('iPhone')));
  if (!pick)
    throw new Error(
      `no iOS simulator ${device ? `named "${device}"` : 'available'} (xcrun simctl list devices)`,
    );
  if (pick.state !== 'Booted') {
    log(`booting the iOS simulator ${pick.name}…`);
    await run('xcrun', ['simctl', 'boot', pick.udid], { timeoutMs: 180_000 });
    await run('xcrun', ['simctl', 'bootstatus', pick.udid, '-b'], { timeoutMs: 300_000 });
  }
  await run('open', ['-a', 'Simulator']).catch(() => undefined);
  return pick.udid;
}

/** Package name of an APK, read with the newest build-tools' aapt2. */
export async function apkPackage(apk: string): Promise<string> {
  const bt = join(androidSdk(), 'build-tools');
  const latest = readdirSync(bt).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  if (!latest) throw new Error('Android build-tools are not installed (needed to read the APK package name)');
  const out = await run(join(bt, latest, 'aapt2'), ['dump', 'badging', apk]);
  const m = /package: name='([^']+)'/.exec(out);
  if (!m) throw new Error(`could not read the package name of ${apk}`);
  return m[1]!;
}

/** CFBundleIdentifier of an iOS (Info.plist at the root) or macOS (Contents/Info.plist) app bundle. */
export async function bundleId(app: string): Promise<string> {
  const plist = existsSync(join(app, 'Contents', 'Info.plist'))
    ? join(app, 'Contents', 'Info.plist')
    : join(app, 'Info.plist');
  return (await run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist])).trim();
}

/**
 * avfoundation index of the main screen ("Capture screen 0") for Mac2 screen recording, or null. Never a
 * camera: the device list starts with cameras, so the index is looked up by name.
 */
export async function macScreenDevice(): Promise<number | null> {
  const out = await new Promise<string>((resolve) => {
    execFile(
      'ffmpeg',
      ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
      (_e, so, se) => resolve(`${so}${se}`),
    );
  });
  const m = /\[(\d+)\] Capture screen 0/.exec(out);
  return m ? Number(m[1]) : null;
}

/** Registers a freshly built macOS app with Launch Services, so it can be activated by bundle id. */
export async function registerMacApp(app: string): Promise<void> {
  await run(
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', app],
  );
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

/** Where the Appium drivers live: APPIUM_HOME, else apps/worker/.appium (installed by `pnpm appium:setup`). */
export function appiumHome(): string {
  return process.env.APPIUM_HOME ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.appium');
}

export interface AppiumServer {
  port: number;
  stop(): Promise<void>;
}

/** Starts a private Appium server on a free local port (one per run) and waits until it answers. */
export async function startAppium(log: (m: string) => void): Promise<AppiumServer> {
  const port = await freePort();
  const bin = join(dirname(createRequire(import.meta.url).resolve('appium/package.json')), 'index.js');
  const child: ChildProcess = spawn(
    process.execPath,
    [bin, '--address', '127.0.0.1', '--port', String(port), '--log-level', 'error', '--log-no-colors'],
    { env: { ...toolEnv(), APPIUM_HOME: appiumHome() }, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr?.on('data', (b: Buffer) => {
    if (stderr.length < 4000) stderr += b.toString('utf8');
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Appium exited: ${stderr.trim().slice(0, 500)}`);
    const ok = await fetch(`http://127.0.0.1:${port}/status`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) {
      log(`Appium is listening on 127.0.0.1:${port}`);
      return {
        port,
        stop: async () => {
          if (child.exitCode !== null) return;
          child.kill('SIGTERM');
          await new Promise((r) => {
            const t = setTimeout(() => {
              child.kill('SIGKILL');
              r(null);
            }, 5000);
            child.once('exit', () => {
              clearTimeout(t);
              r(null);
            });
          });
        },
      };
    }
    await sleep(500);
  }
  child.kill('SIGKILL');
  throw new Error('Appium did not start within 60 s');
}
