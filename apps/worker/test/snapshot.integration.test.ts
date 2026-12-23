import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { RefTracker, StaleRefError } from '../src/browser/snapshot.ts';
import { stableLocator } from '../src/browser/locator.ts';
import { settle } from '../src/browser/settle.ts';
import { DEMO_URL, ensureDemoTarget } from './helpers.ts';

let stop: () => void;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

beforeAll(async () => {
  stop = await ensureDemoTarget();
  browser = await chromium.launch();
  ctx = await browser.newContext({ baseURL: DEMO_URL, viewport: { width: 1280, height: 800 } });
  page = await ctx.newPage();
  await page.goto('/login');
  await settle(page, 8000);
  await page.getByLabel('Email').fill('demo@example.com');
  await page.getByLabel('Password').fill('demo1234');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL('**/notes');
}, 60_000);
afterAll(async () => {
  await browser?.close();
  stop?.();
});

describe('accessibility snapshot on the demo target', () => {
  it('lists interactive elements with roles, names and generation-scoped refs', async () => {
    const refs = new RefTracker();
    const snap = await refs.snapshot(page);
    expect(snap.gen).toBe(1);
    expect(snap.url).toMatch(/\/notes$/);
    expect(snap.text).toMatch(/\[e1-\d+\] link "Notes"/);
    expect(snap.text).toMatch(/\[e1-\d+\] searchbox|textbox "Search/);
    expect(snap.text).toContain('Welcome to Notely');
    expect(snap.elements.every((e) => e.ref.startsWith('e1-'))).toBe(true);
    const newNote = snap.elements.find((e) => e.testId === 'new-note');
    expect(newNote).toBeTruthy();
    expect(await stableLocator(page, newNote!)).toBe("page.getByTestId('new-note')");
  });

  it('masks password values and reports field state', async () => {
    const p2 = await browser.newPage({ baseURL: DEMO_URL });
    await p2.goto('/login');
    await settle(p2, 8000);
    await p2.getByLabel('Password').fill('hunter2');
    const snap = await new RefTracker().snapshot(p2);
    expect(snap.text).not.toContain('hunter2');
    expect(snap.text).toMatch(/textbox "Password".*••••/);
    await p2.close();
  });

  it('invalidates refs on navigation and rejects stale ones', async () => {
    const refs = new RefTracker();
    const s1 = await refs.snapshot(page);
    const first = s1.elements[0]!.ref;
    expect(() => refs.element(first)).not.toThrow();
    refs.invalidate(); // what the session does on framenavigated
    expect(() => refs.element(first)).toThrow(StaleRefError);
    const s2 = await refs.snapshot(page);
    expect(s2.gen).toBe(2);
    expect(() => refs.element(first)).toThrow(/stale ref/);
    expect(() => refs.locator(page, s2.elements[0]!.ref)).not.toThrow();
  });

  it('stays bounded on big pages', async () => {
    await page.evaluate(() => {
      const box = document.createElement('div');
      for (let i = 0; i < 1000; i++)
        box.appendChild(Object.assign(document.createElement('button'), { textContent: `b${i}` }));
      document.body.appendChild(box);
    });
    const snap = await new RefTracker().snapshot(page);
    expect(snap.elements.length).toBeLessThanOrEqual(400);
    await page.reload();
  });
});
