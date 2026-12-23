import { expect, test } from '@playwright/test';
import { devLogin } from './helpers.ts';

// Phase 9.7: a brand-new workspace walks the getting-started path. No external calls: the key below fails
// the local shape check before any provider round trip, and the repo picker shows its "connect GitHub" state.
test('new workspace: checklist → connections → repositories → run wizard → dismiss → delete', async ({
  page,
}) => {
  await devLogin(page);
  const name = `Onboarding ${Date.now().toString(36)}`;
  const created = await page.request.post('/api/workspaces', { data: { name } });
  expect(created.ok()).toBe(true);
  const ws = (await created.json()) as { id: string };

  await page.goto('/');
  const start = page.getByTestId('getting-started');
  await expect(start).toBeVisible();
  await expect(start).toContainText('0 of 4 done');
  for (const id of ['ai', 'git', 'repo', 'run'])
    await expect(page.getByTestId(`start-step-${id}`)).toHaveAttribute('data-done', 'false');

  // Step 1 → Connections: every provider is offered; a malformed key is refused with a clear reason.
  await page.getByTestId('start-step-ai').click();
  await page.waitForURL(`/workspaces/${ws.id}/connections`);
  for (const kind of ['anthropic', 'openai', 'gemini', 'openrouter', 'github', 'slack', 'clickup'])
    await expect(page.getByTestId(`conn-${kind}`)).toBeVisible();
  const anthropic = page.getByTestId('conn-anthropic');
  await anthropic.locator('input[autocomplete="off"]').first().fill('not-a-claude-key');
  await anthropic.locator('form button[type="submit"], form button:not([type])').first().click();
  await expect(page.getByText('Anthropic keys start with sk-ant-.')).toBeVisible();

  // Step 3 → Repositories: empty, with the add panel explaining what to connect.
  await page.goto('/');
  await page.getByTestId('start-step-repo').click();
  await page.waitForURL(`/workspaces/${ws.id}/repos`);
  await expect(page.getByTestId('add-repo')).toBeVisible();

  // Step 4 → the wizard lists repositories from every workspace of the user; the new one adds none. With no
  // repositories at all (a fresh database) it asks for one first.
  await page.goto('/runs/new');
  const addRepo = page.getByRole('link', { name: 'Add repository' });
  const repoList = page.locator('main ul li button');
  await expect(addRepo.or(repoList.first())).toBeVisible();
  await expect(repoList.filter({ hasText: name })).toHaveCount(0);

  // Dismiss hides the checklist for this workspace only.
  await page.goto('/');
  await page.waitForLoadState('networkidle'); // hydrated: the button's handler is attached
  await start.getByRole('button', { name: 'Hide for this workspace' }).click();
  await expect(start).toBeHidden();
  await page.reload();
  await expect(page.getByTestId('getting-started')).toBeHidden();

  // Clean up through the danger zone (typed-name confirmation).
  await page.goto(`/workspaces/${ws.id}`);
  await page.getByPlaceholder(name).fill(name);
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await page.waitForURL('/');
});
