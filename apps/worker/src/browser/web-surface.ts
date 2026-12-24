import type { Platform } from '@air/shared';
import { settle } from './settle.ts';
import { stableLocator } from './locator.ts';
import { clearHighlight, highlight } from './overlay.ts';
import type { ScenarioPage } from './session.ts';
import type { CheckKind, CheckOutcome, Surface, SurfaceAction, SurfaceElement } from '../surface/types.ts';

/** The Playwright page of one scenario, behind the surface interface the tool layer uses. */
export class WebSurface implements Surface {
  readonly platform: Platform = 'web';
  readonly sp: ScenarioPage;
  private readonly previewUrl: string;

  constructor(sp: ScenarioPage, previewUrl: string) {
    this.sp = sp;
    this.previewUrl = previewUrl;
  }

  async snapshot(): Promise<string> {
    try {
      await settle(this.sp.page, 1500);
      return (await this.sp.refs.snapshot(this.sp.page)).text;
    } catch (e) {
      return `(snapshot failed: ${(e as Error).message})`;
    }
  }

  element(ref: string): SurfaceElement {
    return this.sp.refs.element(ref);
  }

  async screenshot(quality = 70): Promise<Buffer | null> {
    try {
      return await this.sp.page.screenshot({ type: 'jpeg', quality, timeout: 5000 });
    } catch {
      return null;
    }
  }

  highlight(ref: string | null, label: string, approval: boolean) {
    return highlight(this.sp.page, ref, label, approval);
  }

  clearHighlight() {
    return clearHighlight(this.sp.page);
  }

  async locatorFor(el: SurfaceElement): Promise<string | null> {
    return stableLocator(this.sp.page, this.sp.refs.element(el.ref)).catch(() => null);
  }

  location(): string {
    return this.sp.page.url();
  }

  takeBlockedNavigation(): string | null {
    const b = this.sp.blockedNavigation;
    this.sp.blockedNavigation = null;
    return b;
  }

  async perform(a: SurfaceAction): Promise<void> {
    const { page } = this.sp;
    const t = { timeout: 8000 };
    const loc = (el: SurfaceElement) => this.sp.refs.locator(page, el.ref);
    switch (a.tool) {
      case 'navigate':
        await page.goto(resolveUrl(a.path, this.previewUrl).toString(), {
          timeout: 20_000,
          waitUntil: 'domcontentloaded',
        });
        return;
      case 'click':
        return loc(a.el).click(t);
      case 'fill':
        return loc(a.el).fill(a.value, t);
      case 'select_option': {
        const l = loc(a.el);
        await l.selectOption(a.value, t).catch(async () => l.selectOption({ label: a.value }, t));
        return;
      }
      case 'press_key':
        return page.keyboard.press(a.key);
      case 'hover':
        return loc(a.el).hover(t);
      case 'scroll': {
        // The wheel scrolls whatever is under the mouse: point at the element first when one is given.
        if (a.el) await loc(a.el).hover(t);
        const sign = a.direction === 'down' || a.direction === 'right' ? 1 : -1;
        const horizontal = a.direction === 'left' || a.direction === 'right';
        return page.mouse.wheel(horizontal ? sign * a.amount : 0, horizontal ? 0 : sign * a.amount);
      }
    }
  }

  settle(afterTool: string): Promise<void> {
    return settle(this.sp.page, afterTool === 'navigate' ? 5000 : 2500);
  }

  async waitForText(text: string, timeoutMs: number): Promise<boolean> {
    try {
      await this.sp.page.getByText(text).first().waitFor({ state: 'visible', timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  wait(ms: number): Promise<void> {
    return this.sp.page.waitForTimeout(ms);
  }

  async check(
    kind: CheckKind,
    input: { ref?: string; role?: string; name?: string; expected: string },
  ): Promise<CheckOutcome> {
    const { page, refs } = this.sp;
    const { expected } = input;
    switch (kind) {
      case 'text_visible': {
        const n = await page.getByText(expected).filter({ visible: true }).count();
        return {
          pass: n > 0,
          actual: n > 0 ? `visible (${n} match${n > 1 ? 'es' : ''})` : 'not visible',
          locator: null,
        };
      }
      case 'element_visible': {
        const el = refs.element(String(input.ref));
        const pass = await refs.locator(page, el.ref).isVisible();
        return {
          pass,
          actual: pass ? 'visible' : 'hidden',
          locator: await stableLocator(page, el).catch(() => null),
        };
      }
      case 'element_value': {
        const el = refs.element(String(input.ref));
        const loc = refs.locator(page, el.ref);
        const actual = ['input', 'textarea', 'select'].includes(el.tag)
          ? await loc.inputValue()
          : ((await loc.textContent()) ?? '').trim();
        return {
          pass: actual === expected || actual.includes(expected),
          actual,
          locator: await stableLocator(page, el).catch(() => null),
        };
      }
      case 'url_matches': {
        const actual = page.url();
        let re: RegExp;
        try {
          re = new RegExp(expected);
        } catch {
          re = new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        }
        return { pass: re.test(actual), actual, locator: null };
      }
      case 'element_count': {
        if (!input.role) throw new Error('element_count requires "role"');
        const role = input.role as Parameters<typeof page.getByRole>[0];
        const n = await page.getByRole(role, input.name ? { name: input.name } : {}).count();
        return {
          pass: n === Number(expected),
          actual: String(n),
          locator: `page.getByRole('${input.role}'${input.name ? `, { name: ${JSON.stringify(input.name)} }` : ''})`,
        };
      }
    }
  }

  invalidate() {
    this.sp.refs.invalidate();
  }
}

export function resolveUrl(path: string, previewUrl: string): URL {
  return /^https?:\/\//i.test(path) ? new URL(path) : new URL(path, previewUrl);
}
