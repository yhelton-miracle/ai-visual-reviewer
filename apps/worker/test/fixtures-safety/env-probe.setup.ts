// Test setup script: proves it runs without the worker's environment and still drives the page.
import type { Page } from 'playwright';

export default async function setup(page: Page, secrets: Record<string, string>): Promise<void> {
  const leaked = ['DATABASE_URL', 'SECRETS_ENCRYPTION_KEY', 'AIR_TEST_PARENT_SECRET'].filter(
    (k) => process.env[k],
  );
  if (leaked.length) throw new Error(`leaked env: ${leaked.join(',')}`);
  await page.evaluate((v) => localStorage.setItem('probe', v), secrets.PROBE ?? 'missing');
}
