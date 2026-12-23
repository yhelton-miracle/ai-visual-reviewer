import type { Locator, Page } from 'playwright';
import type { RefElement } from './snapshot.ts';

const ARIA_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'option',
  'combobox',
  'textbox',
  'slider',
  'searchbox',
  'listbox',
  'heading',
]);

const js = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

type Candidate = { code: string; loc: Locator };

/**
 * Computes a stable Playwright locator string for spec generation (§5.4): the first of testid / role+name /
 * label / placeholder / exact text that resolves to exactly this element; CSS path as a fallback.
 */
export async function stableLocator(page: Page, el: RefElement): Promise<string> {
  const candidates: Candidate[] = [];
  if (el.testId)
    candidates.push({ code: `page.getByTestId(${js(el.testId)})`, loc: page.getByTestId(el.testId) });
  if (el.name && ARIA_ROLES.has(el.role)) {
    const role = el.role as Parameters<Page['getByRole']>[0];
    candidates.push({
      code: `page.getByRole(${js(el.role)}, { name: ${js(el.name)}, exact: true })`,
      loc: page.getByRole(role, { name: el.name, exact: true }),
    });
  }
  if (el.label)
    candidates.push({
      code: `page.getByLabel(${js(el.label)}, { exact: true })`,
      loc: page.getByLabel(el.label, { exact: true }),
    });
  if (el.placeholder)
    candidates.push({
      code: `page.getByPlaceholder(${js(el.placeholder)}, { exact: true })`,
      loc: page.getByPlaceholder(el.placeholder, { exact: true }),
    });
  if (el.name && el.tag !== 'input' && el.tag !== 'textarea' && el.tag !== 'select')
    candidates.push({
      code: `page.getByText(${js(el.name)}, { exact: true })`,
      loc: page.getByText(el.name, { exact: true }),
    });

  for (const c of candidates) {
    try {
      if ((await c.loc.count()) !== 1) continue;
      const same = await c.loc.evaluate((node, ref) => node.getAttribute('data-air-ref') === ref, el.ref);
      if (same) return c.code;
    } catch {
      // try next
    }
  }
  return `page.locator(${js(el.cssPath)})`;
}
