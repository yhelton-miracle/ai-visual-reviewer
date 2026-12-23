import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Plan, parseConfigObject, type AiReviewConfig } from '@air/shared';
import { LlmScript } from '../src/llm/scripted.ts';

export const DEMO_URL = process.env.DEMO_TARGET_URL ?? 'http://localhost:5174';
const DEMO_DIR = fileURLToPath(new URL('../../demo-target', import.meta.url));

async function up(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/login`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

let child: ChildProcess | null = null;
/** Ensures the demo target is reachable, starting `vite dev` if needed. Returns a stop function. */
export async function ensureDemoTarget(): Promise<() => void> {
  if (await up(DEMO_URL)) return () => undefined;
  child = spawn('pnpm', ['exec', 'vite', 'dev', '--port', '5174', '--strictPort'], {
    cwd: DEMO_DIR,
    stdio: 'ignore',
    detached: false,
  });
  for (let i = 0; i < 60; i++) {
    if (await up(DEMO_URL)) return () => child?.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill('SIGTERM');
  throw new Error('demo target did not start');
}

export const demoPlan = (): Plan =>
  Plan.parse(JSON.parse(readFileSync(new URL('../fixtures/demo-plan.json', import.meta.url), 'utf8')));
export const demoScript = () =>
  LlmScript.parse(JSON.parse(readFileSync(new URL('../fixtures/demo-script.json', import.meta.url), 'utf8')));
export const DEMO_SETUP = fileURLToPath(new URL('../fixtures/demo-auth.setup.ts', import.meta.url));

export function testConfig(review: Record<string, unknown> = {}): AiReviewConfig {
  return parseConfigObject({
    version: 1,
    review: { startMode: 'playing', stepDelayMs: 0, mode: 'continuous', ...review },
    limits: { maxCostUsd: 100 },
  });
}
