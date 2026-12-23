import type { BrowserContext, Page } from 'playwright';

/**
 * <air-overlay>: a closed-shadow-root custom element drawn above the page (pointer-events: none) that
 * outlines the element the agent is about to act on, with a label chip. Installed via addInitScript so it
 * survives navigations (§5.3).
 */
function installOverlay() {
  if (customElements.get('air-overlay')) return;
  class AirOverlay extends HTMLElement {
    private root: ShadowRoot;
    private box: HTMLDivElement;
    private chip: HTMLDivElement;
    private target: Element | null = null;
    private raf = 0;
    constructor() {
      super();
      this.root = this.attachShadow({ mode: 'closed' });
      this.root.innerHTML = `<style>
        :host{position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block}
        .box{position:fixed;border:2px solid #8b5cf6;border-radius:6px;box-shadow:0 0 0 4px rgba(139,92,246,.18),0 0 24px rgba(139,92,246,.35);transition:all .18s ease;display:none}
        .chip{position:fixed;display:none;font:600 12px/1.2 ui-sans-serif,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#8b5cf6,#ec4899);padding:4px 9px;border-radius:999px;white-space:nowrap;box-shadow:0 4px 14px rgba(139,92,246,.4)}
        .box.risk{border-color:#f43f5e;box-shadow:0 0 0 4px rgba(244,63,94,.18),0 0 24px rgba(244,63,94,.35)}
        .chip.risk{background:linear-gradient(135deg,#f43f5e,#f97316)}
      </style><div class="box"></div><div class="chip"></div>`;
      this.box = this.root.querySelector('.box')!;
      this.chip = this.root.querySelector('.chip')!;
    }
    show(selector: string, label: string, risky: boolean) {
      this.target = document.querySelector(selector);
      this.chip.textContent = label;
      this.box.classList.toggle('risk', risky);
      this.chip.classList.toggle('risk', risky);
      cancelAnimationFrame(this.raf);
      const tick = () => {
        this.place();
        this.raf = requestAnimationFrame(tick);
      };
      tick();
    }
    showLabelOnly(label: string, risky: boolean) {
      this.target = null;
      cancelAnimationFrame(this.raf);
      this.box.style.display = 'none';
      this.chip.textContent = label;
      this.chip.classList.toggle('risk', risky);
      Object.assign(this.chip.style, { display: 'block', left: '16px', top: '16px' });
    }
    place() {
      if (!this.target || !this.target.isConnected) {
        this.box.style.display = 'none';
        this.chip.style.display = 'none';
        return;
      }
      const r = this.target.getBoundingClientRect();
      Object.assign(this.box.style, {
        display: 'block',
        left: `${r.left - 4}px`,
        top: `${r.top - 4}px`,
        width: `${r.width + 8}px`,
        height: `${r.height + 8}px`,
      });
      const top = r.top - 30 < 4 ? r.bottom + 8 : r.top - 30;
      Object.assign(this.chip.style, {
        display: 'block',
        left: `${Math.max(4, r.left - 4)}px`,
        top: `${top}px`,
      });
    }
    clear() {
      cancelAnimationFrame(this.raf);
      this.target = null;
      this.box.style.display = 'none';
      this.chip.style.display = 'none';
    }
  }
  customElements.define('air-overlay', AirOverlay);
  const mount = () => {
    if (!document.querySelector('air-overlay'))
      document.documentElement.appendChild(document.createElement('air-overlay'));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}

type OverlayEl = HTMLElement & {
  show(sel: string, label: string, risky: boolean): void;
  showLabelOnly(label: string, risky: boolean): void;
  clear(): void;
};

export async function installOverlayScript(context: BrowserContext) {
  await context.addInitScript(installOverlay);
}

export async function highlight(page: Page, ref: string | null, label: string, risky = false) {
  await page
    .evaluate(
      ({ ref, label, risky }) => {
        const o = document.querySelector('air-overlay') as OverlayEl | null;
        if (!o?.show) return;
        if (ref) o.show(`[data-air-ref="${ref}"]`, label, risky);
        else o.showLabelOnly(label, risky);
      },
      { ref, label, risky },
    )
    .catch(() => undefined);
}

export async function clearHighlight(page: Page) {
  await page
    .evaluate(() => (document.querySelector('air-overlay') as OverlayEl | null)?.clear?.())
    .catch(() => undefined);
}
