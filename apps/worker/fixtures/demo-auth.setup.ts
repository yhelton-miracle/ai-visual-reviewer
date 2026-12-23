// Example `auth.setupScript` for the demo target: logs in once per run; the worker reuses the session.
import type { Page } from 'playwright';

export default async function setup(page: Page, secrets: Record<string, string>): Promise<void> {
  await page.goto('/login');
  await page.waitForLoadState('networkidle'); // let the app hydrate before typing
  await page.getByLabel('Email').fill(secrets.TEST_USER_EMAIL ?? 'demo@example.com');
  await page.getByLabel('Password').fill(secrets.TEST_USER_PASSWORD ?? 'demo1234');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL('**/notes');
}
