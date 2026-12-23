import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import type { FrameMeta } from '@air/shared';
import { LiveView } from '../src/browser/live.ts';
import type { BrowserSession, ScenarioPage } from '../src/browser/session.ts';
import { RefTracker } from '../src/browser/snapshot.ts';
import { settle } from '../src/browser/settle.ts';
import { DEMO_URL, ensureDemoTarget } from './helpers.ts';

let stop: () => void;
let browser: Browser;
beforeAll(async () => {
  stop = await ensureDemoTarget();
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  stop?.();
});

describe('LiveView (screencast + takeover input)', () => {
  it('streams frames only while watched and replays mouse/keyboard input', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${DEMO_URL}/login`);
    await settle(page, 8000);
    const sp = {
      context,
      page,
      refs: new RefTracker(),
      dir: '',
      blockedNavigation: null,
    } satisfies ScenarioPage;
    const fakeSession = { current: sp, onPage: () => () => undefined } as unknown as BrowserSession;

    const frames: Uint8Array[] = [];
    const metas: FrameMeta[] = [];
    const live = new LiveView(fakeSession, { frame: (f) => frames.push(f), meta: (m) => metas.push(m) });
    await new Promise((r) => setTimeout(r, 300));
    expect(frames).toHaveLength(0); // nobody watching

    live.setWatching(true);
    await page.mouse.move(10, 10); // nudge a repaint
    await expect.poll(() => frames.length, { timeout: 5000 }).toBeGreaterThan(0);
    expect(frames[0]![0]).toBe(0xff); // JPEG
    expect(metas[0]).toMatchObject({ deviceWidth: 1280, deviceHeight: 800 });

    // click into the email field and type, the way the dashboard sends takeover input
    const box = (await page.getByLabel('Email').boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await live.input({
      type: 'input.mouse',
      kind: 'down',
      x,
      y,
      button: 'left',
      clickCount: 1,
      v: 1,
      runId: 'r',
      ts: 0,
    });
    await live.input({
      type: 'input.mouse',
      kind: 'up',
      x,
      y,
      button: 'left',
      clickCount: 1,
      v: 1,
      runId: 'r',
      ts: 0,
    });
    for (const ch of 'hi@x.io') {
      await live.input({
        type: 'input.key',
        kind: 'down',
        key: ch,
        code: '',
        text: ch,
        modifiers: 0,
        v: 1,
        runId: 'r',
        ts: 0,
      });
      await live.input({
        type: 'input.key',
        kind: 'up',
        key: ch,
        code: '',
        modifiers: 0,
        v: 1,
        runId: 'r',
        ts: 0,
      });
    }
    await live.input({
      type: 'input.key',
      kind: 'down',
      key: 'Backspace',
      code: 'Backspace',
      modifiers: 0,
      v: 1,
      runId: 'r',
      ts: 0,
    });
    await expect.poll(() => page.getByLabel('Email').inputValue()).toBe('hi@x.i');

    live.setWatching(false);
    await new Promise((r) => setTimeout(r, 300));
    const n = frames.length;
    await page.mouse.move(50, 50);
    await new Promise((r) => setTimeout(r, 400));
    expect(frames.length).toBeLessThanOrEqual(n + 1);
    await live.dispose();
    await context.close();
  });
});
