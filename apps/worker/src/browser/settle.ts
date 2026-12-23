import type { Page } from 'playwright';

/**
 * Waits until the page is usable: `load`, then a short network-idle window so client frameworks finish
 * hydrating (hydration can reset inputs typed into server-rendered markup). Never throws; bounded.
 */
export async function settle(page: Page, maxMs = 3000): Promise<void> {
  const start = Date.now();
  await page.waitForLoadState('load', { timeout: maxMs }).catch(() => undefined);
  const left = Math.max(300, maxMs - (Date.now() - start));
  await page.waitForLoadState('networkidle', { timeout: left }).catch(() => undefined);
}
