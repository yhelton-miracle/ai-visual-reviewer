import { expect, test, type Page } from '@playwright/test';
import { devLogin, expectMode, startDevRun } from './helpers.ts';

/** Plays the current feature to its result card, approving any risky step on the way. */
async function untilResult(page: Page) {
  const result = page.getByTestId('feature-result');
  const approve = page.getByTestId('approve');
  for (let i = 0; i < 120; i++) {
    if (await result.isVisible()) return;
    if (await approve.isVisible()) await approve.click().catch(() => undefined);
    await page.waitForTimeout(500);
  }
  await expect(result).toBeVisible();
}

test('guided review: briefing → test → result → re-run → next → final review → submit', async ({ page }) => {
  test.setTimeout(240_000);
  const run = await startDevRun(['--persist'], {
    guided: true,
    speed: 500,
    url: 'http://localhost:5174/?bug=1',
  });
  try {
    await devLogin(page);
    await page.goto(`/runs/${run.runId}`);
    await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'open');

    // ── feature 1: briefing, then OK (Enter) starts the automatic test ──
    const briefing = page.getByTestId('briefing-overlay');
    await expect(briefing).toBeVisible({ timeout: 30_000 });
    await expect(briefing).toContainText('Feature 1 of 3');
    await expect(page.getByTestId('feature-stepper')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(briefing).toBeHidden();
    await expectMode(page, 'playing');

    // the comment drawer pauses the test and restores it on close
    await page.keyboard.press('c');
    await expect(page.getByTestId('comment-drawer')).toBeVisible();
    await expectMode(page, 'paused');
    await page.getByTestId('kind-ux').click();
    await page.getByTestId('comment-body').fill('Button label is cut off on small screens');
    await page.getByTestId('comment-save').click();
    await expect(page.getByTestId('comment-drawer')).toBeHidden();
    await expectMode(page, 'playing');

    // pause / play inside the feature
    await page.getByTestId('ctl-pause').click();
    await expectMode(page, 'paused');
    await page.getByTestId('ctl-play').click();

    await untilResult(page);
    const result = page.getByTestId('feature-result');
    await expect(result.getByTestId('result-scenario')).toHaveCount(2);
    await expect(result).toContainText('Button label is cut off');
    // ?bug=1 makes the title check fail → an AI suggestion waits for a decision
    await expect(result.getByTestId('ai-accept')).toBeVisible();

    // re-run with an instruction: attempt 2, briefing not shown again
    await result.getByTestId('rerun').click();
    await page.getByTestId('rerun-instruction').fill('use a very long note title');
    await page.getByTestId('rerun-go').click();
    await expect(result).toBeHidden();
    await untilResult(page);
    await expect(page.getByTestId('feature-result')).toContainText('Attempt 2');

    // checklist + outcome, then next
    const card = page.getByTestId('feature-result');
    for (const btn of await card.getByTestId('check-confirmed').all()) await btn.click();
    await card.getByTestId('outcome-changes_requested').click();
    await card.getByTestId('next-feature').click();

    // ── feature 2: skip with a reason ──
    await expect(briefing).toContainText('Feature 2 of 3', { timeout: 30_000 });
    await page.getByTestId('briefing-skip').click();
    await page.getByTestId('skip-reason').fill('Delete endpoint is not deployed yet');
    await page.getByTestId('skip-confirm').click();

    // ── feature 3: test, accept, go to final review ──
    await expect(briefing).toContainText('Feature 3 of 3', { timeout: 30_000 });
    await page.getByTestId('briefing-start').click();
    await untilResult(page);
    const last = page.getByTestId('feature-result');
    await last.getByTestId('outcome-accepted').click();
    await expect(last.getByTestId('next-feature')).toContainText('final review');
    await last.getByTestId('next-feature').click();
    if (
      await page
        .getByTestId('confirm-next')
        .isVisible()
        .catch(() => false)
    )
      await page.getByTestId('confirm-next').click();

    await page.getByTestId('go-review').click({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/review$/);

    // ── final review ──
    await expect(page.getByTestId('review-feature')).toHaveCount(3);
    await expect(page.getByTestId('total-changes')).toHaveText('1');
    await expect(page.getByTestId('total-accepted')).toHaveText('1');
    await expect(page.getByTestId('issues')).toContainText('AI suggestion');
    await page.getByTestId('dismiss-remaining').click();
    await expect(page.getByTestId('issues')).toBeHidden();

    // edit a comment inline
    const item = page.getByTestId('feedback-item').filter({ hasText: 'Button label is cut off' });
    await item.hover();
    await item.getByTitle('Edit').click();
    const editor = page.getByTestId('feedback-item').filter({ has: page.locator('textarea') });
    await editor.locator('textarea').fill('Button label is cut off below 400px');
    await editor.getByRole('button', { name: 'Save feedback' }).click();
    await expect(page.getByTestId('feedback-item').filter({ hasText: 'below 400px' })).toBeVisible();

    await page.getByTestId('overall').fill('Nice progress — one fix needed.');
    await expect(page.getByTestId('preview-github')).toContainText('one fix needed', { timeout: 10_000 });
    await page.getByTestId('submit').click();
    await page.getByTestId('submit-go').click();
    await expect(page.getByTestId('submitted')).toContainText('Version 1');
    await expect(page.getByTestId('edit-resubmit')).toBeVisible();
  } finally {
    run.proc.kill('SIGTERM');
  }
});
