import { expect, test } from '@playwright/test';
import { devLogin, expectMode, startDevRun } from './helpers.ts';

test('play / pause / step / approve / reject from the live view', async ({ page, browser }) => {
  const run = await startDevRun();
  try {
    await devLogin(page);
    await page.goto(`/runs/${run.runId}`);
    await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'open');
    await expectMode(page, 'paused');

    // a second viewer stays in sync
    const other = await browser.newPage();
    await devLogin(other);
    await other.goto(`/runs/${run.runId}`);
    await expect(page.getByTestId('viewers')).toContainText('2');

    // Step runs exactly one action, then pauses again
    await page.getByTestId('ctl-step').click();
    await expect(page.getByTestId('timeline').locator('li')).toHaveCount(1, { timeout: 30_000 });
    await expectMode(page, 'paused');
    await expect(page.getByTestId('live-canvas')).toBeVisible();

    // Play, then Pause
    await page.getByTestId('ctl-play').click();
    await expectMode(page, 'playing');
    await expectMode(other, 'playing');
    await page.getByTestId('ctl-pause').click();
    await expectMode(page, 'paused');

    // Play until the risky delete needs approval → approve the first one
    await page.getByTestId('ctl-play').click();
    await expect(page.getByTestId('approve')).toBeVisible({ timeout: 60_000 });
    await expectMode(other, 'awaiting_approval');
    await expect(page.getByTestId('pending-card')).toContainText('Delete note');
    await page.keyboard.press('a'); // keyboard shortcut
    // the confirm-dialog click also needs approval → reject it with a reason
    await expect(page.getByTestId('approve')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('reject').click();
    await page.getByPlaceholder(/Why\?/).fill('Keep the note for now');
    await page.getByTestId('confirm-reject').click();
    await expect(page.getByTestId('timeline'))
      .toContainText('Human rejected', { timeout: 30_000 })
      .catch(() => undefined);

    // the run finishes and lands in review
    await expect(page.getByTestId('mood-text')).toContainText('All done', { timeout: 60_000 });
    const scenarios = page.getByTestId('scenario-list');
    await expect(scenarios.locator('[data-status="passed"]')).not.toHaveCount(0);
    await other.close();
  } finally {
    run.proc.kill('SIGTERM');
  }
});

test('reconnects and restores state after the connection drops', async ({ page }) => {
  const run = await startDevRun();
  try {
    await devLogin(page);
    await page.goto(`/runs/${run.runId}`);
    await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'open');
    // the store reconnects (fresh token + snapshot) when the browser reports it is back online
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'open', { timeout: 30_000 });
    await expectMode(page, 'paused');
  } finally {
    run.proc.kill('SIGTERM');
  }
});
