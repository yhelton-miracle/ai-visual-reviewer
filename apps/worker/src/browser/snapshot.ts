import type { Locator, Page } from 'playwright';

/** Metadata for one ref'd element (kept worker-side for target labels and locator generation). */
export interface RefElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  testId: string | null;
  label: string | null;
  placeholder: string | null;
  inputType: string | null;
  value: string | null;
  checked: boolean | null;
  offscreen: boolean;
  disabled: boolean;
  cssPath: string;
}

export interface SnapshotResult {
  gen: number;
  url: string;
  title: string;
  text: string;
  elements: RefElement[];
}

export class StaleRefError extends Error {
  constructor(ref: string) {
    super(`stale ref ${ref}, call snapshot first`);
  }
}

export const MAX_ELEMENTS = 400;

interface RawSnapshot {
  url: string;
  title: string;
  dialog: string | null;
  alerts: { text: string; role: string }[];
  lines: { kind: 'context' | 'el'; text: string; el?: Omit<RefElement, 'ref'> & { idx: number } }[];
}

/**
 * Runs in the page. Walks the DOM (incl. open shadow roots, skipping <air-overlay>), tags interactive
 * elements with `data-air-ref="e<g>-<i>"` and returns a compact description. Must be self-contained.
 */
function collect(args: { gen: number; max: number }): RawSnapshot {
  const { gen, max } = args;
  const INTERACTIVE =
    'a[href],button,input,select,textarea,summary,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
  const ROLES = new Set([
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
  ]);
  const CONTEXT = 'h1,h2,h3,h4,h5,h6,[role="alert"],[role="status"],[role="dialog"],dialog[open],label,th';

  for (const old of document.querySelectorAll('[data-air-ref]')) old.removeAttribute('data-air-ref');

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clean = (s: string | null | undefined, n = 80) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (cv && !cv.call(el, { checkOpacity: true, checkVisibilityCSS: true })) return false;
    return true;
  };

  const labelFor = (el: Element): string | null => {
    const id = el.getAttribute('id');
    if (id) {
      const root = el.getRootNode() as Document | ShadowRoot;
      const l = root.querySelector?.(`label[for="${CSS.escape(id)}"]`);
      if (l) return clean(l.textContent);
    }
    const wrap = el.closest('label');
    if (wrap) return clean(wrap.textContent);
    return null;
  };

  const accName = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      if (clean(t)) return clean(t);
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const l = labelFor(el);
      if (l) return l;
    }
    const ph = el.getAttribute('placeholder');
    if (ph) return clean(ph);
    const title = el.getAttribute('title') ?? el.getAttribute('alt');
    if (title) return clean(title);
    if (tag === 'input' && ['submit', 'button', 'reset'].includes((el as HTMLInputElement).type))
      return clean((el as HTMLInputElement).value);
    return clean((el as HTMLElement).innerText ?? el.textContent);
  };

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el as HTMLInputElement).type;
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if ((el as HTMLElement).isContentEditable) return 'textbox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    return 'generic';
  };

  const cssPath = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur.nodeType === 1 && parts.length < 6) {
      const tag = cur.tagName.toLowerCase();
      const id = cur.getAttribute('id');
      if (id && /^[A-Za-z][\w-]*$/.test(id)) {
        parts.unshift(`${tag}#${id}`);
        break;
      }
      const parent: Element | null = cur.parentElement;
      if (!parent) {
        parts.unshift(tag);
        break;
      }
      const sibs = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
      parts.unshift(sibs.length > 1 ? `${tag}:nth-of-type(${sibs.indexOf(cur) + 1})` : tag);
      cur = parent;
    }
    return parts.join(' > ');
  };

  const out: RawSnapshot = { url: location.href, title: document.title, dialog: null, alerts: [], lines: [] };
  let idx = 0;

  const SKIP = new Set(['air-overlay', 'script', 'style', 'template', 'noscript', 'svg']);
  const process = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') ?? '';
    const isInteractive = el.matches(INTERACTIVE) || ROLES.has(role);
    if (isInteractive && idx < max && visible(el)) {
      idx += 1;
      const ref = `e${gen}-${idx}`;
      el.setAttribute('data-air-ref', ref);
      const r = el.getBoundingClientRect();
      const input = el as HTMLInputElement;
      const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
      const inputType = tag === 'input' ? input.type : null;
      const secret = inputType === 'password';
      const toggle = inputType === 'checkbox' || inputType === 'radio';
      out.lines.push({
        kind: 'el',
        text: '',
        el: {
          idx,
          role: roleOf(el),
          name: accName(el),
          tag,
          testId: el.getAttribute('data-testid'),
          label: isField ? labelFor(el) : null,
          placeholder: el.getAttribute('placeholder'),
          inputType,
          value: !isField || toggle ? null : secret ? (input.value ? '••••' : '') : clean(input.value, 60),
          checked: toggle ? input.checked : null,
          offscreen: r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw,
          disabled:
            (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true',
          cssPath: cssPath(el),
        },
      });
    } else if (el.matches(CONTEXT) && visible(el)) {
      const t = clean((el as HTMLElement).innerText ?? el.textContent, 120);
      if ((role === 'alert' || role === 'status') && t) out.alerts.push({ text: t, role });
      else if (role === 'dialog' || tag === 'dialog') {
        out.dialog = clean(
          el.getAttribute('aria-label') ?? el.querySelector('h1,h2,h3')?.textContent ?? 'dialog',
        );
      } else if (t && tag !== 'label') out.lines.push({ kind: 'context', text: `${tag} "${t}"` });
    }
  };
  const visit = (root: ParentNode) => {
    for (const el of Array.from(root.children)) {
      if (SKIP.has(el.tagName.toLowerCase())) continue;
      process(el);
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) visit(sr);
      visit(el);
    }
  };
  visit(document);
  return out;
}

function q(s: string): string {
  return JSON.stringify(s);
}

export function formatSnapshot(raw: RawSnapshot, gen: number): { text: string; elements: RefElement[] } {
  const elements: RefElement[] = [];
  const lines: string[] = [];
  lines.push(`URL: ${raw.url}   Title: ${raw.title}`);
  const alerts = raw.alerts.length ? raw.alerts.map((a) => `${q(a.text)} (${a.role})`).join(', ') : 'none';
  lines.push(`[dialog] ${raw.dialog ? q(raw.dialog) : 'none'}   [alerts] ${alerts}`);
  for (const l of raw.lines) {
    if (l.kind === 'context') {
      lines.push(l.text);
      continue;
    }
    const e = l.el!;
    const ref = `e${gen}-${e.idx}`;
    const { idx: _idx, ...rest } = e;
    elements.push({ ref, ...rest });
    let s = `[${ref}] ${e.role} ${q(e.name)}`;
    if (e.value !== null) s += ` value=${q(e.value)}`;
    if (e.checked !== null) s += e.checked ? ' checked' : ' unchecked';
    if (e.disabled) s += ' disabled';
    if (e.offscreen) s += ' offscreen';
    lines.push(s);
  }
  if (elements.length >= MAX_ELEMENTS)
    lines.push(`[truncated at ${MAX_ELEMENTS} elements — scroll or navigate to see more]`);
  return { text: lines.join('\n'), elements };
}

/**
 * Tracks the ref generation for one page. Refs are valid only for the latest snapshot; navigation and
 * human takeover invalidate them until the next snapshot (§5.2).
 */
export class RefTracker {
  private gen = 0;
  private valid = false;
  private elements = new Map<string, RefElement>();

  get generation() {
    return this.gen;
  }

  invalidate() {
    this.valid = false;
  }

  async snapshot(page: Page): Promise<SnapshotResult> {
    this.gen += 1;
    const gen = this.gen;
    const raw = await page.evaluate(collect, { gen, max: MAX_ELEMENTS });
    const { text, elements } = formatSnapshot(raw, gen);
    this.elements = new Map(elements.map((e) => [e.ref, e]));
    this.valid = true;
    return { gen, url: raw.url, title: raw.title, text, elements };
  }

  element(ref: string): RefElement {
    const m = /^e(\d+)-(\d+)$/.exec(ref);
    if (!m || Number(m[1]) !== this.gen || !this.valid) throw new StaleRefError(ref);
    const el = this.elements.get(ref);
    if (!el) throw new Error(`unknown ref ${ref}`);
    return el;
  }

  locator(page: Page, ref: string): Locator {
    this.element(ref);
    return page.locator(`[data-air-ref="${ref}"]`);
  }
}
