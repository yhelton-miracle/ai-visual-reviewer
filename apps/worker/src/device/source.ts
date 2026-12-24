import type { Platform } from '@air/shared';
import { StaleRefError } from '../browser/snapshot.ts';
import { scrubTokens } from '../llm/redact.ts';

/**
 * Appium page source → the agent's text snapshot (Phase 10). Android (UiAutomator2), iOS (XCUITest) and
 * macOS (Mac2) all return XML; this keeps the elements a person could see or use, gives them refs, and
 * remembers where they are (tap point) and how to find them again (positional XPath).
 */
export interface SourceNode {
  tag: string;
  attrs: Record<string, string>;
  children: SourceNode[];
  xpath: string;
  depth: number;
}

export interface AppElement {
  ref: string;
  role: string;
  name: string;
  value: string | null;
  editable: boolean;
  /** Tappable or typeable (a plain label is not). */
  interactive: boolean;
  /** Tap point and frame, in the driver's coordinate space (device pixels on Android, points on Apple). */
  x: number;
  y: number;
  rect: { x: number; y: number; width: number; height: number };
  xpath: string;
  /** Best stable selector for spec generation: accessibility id, resource id, else XPath. */
  selector: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10),
      );
    return ENTITIES[e] ?? m;
  });
}

/** A small, forgiving XML reader: page sources are machine-written (no CDATA, comments or mixed text). */
export function parseSource(xml: string): SourceNode | null {
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  const attrRe = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  const root: SourceNode = { tag: '#root', attrs: {}, children: [], xpath: '', depth: -1 };
  const stack: SourceNode[] = [root];
  for (let m = tagRe.exec(xml); m; m = tagRe.exec(xml)) {
    const [, closing, tag, rawAttrs, selfClosing] = m;
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const parent = stack[stack.length - 1]!;
    const attrs: Record<string, string> = {};
    for (let a = attrRe.exec(rawAttrs ?? ''); a; a = attrRe.exec(rawAttrs ?? ''))
      attrs[a[1]!] = scrubTokens(decode(a[2]!)); // an app's URL bar can show an access token
    const sameTag = parent.children.filter((c) => c.tag === tag).length + 1;
    const node: SourceNode = {
      tag: tag!,
      attrs,
      children: [],
      xpath: `${parent.xpath}/${tag}[${sameTag}]`,
      depth: parent.depth + 1,
    };
    parent.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root.children[0] ?? null;
}

function frame(a: Record<string, string>): AppElement['rect'] | null {
  if (a.bounds) {
    const m = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(a.bounds);
    if (m) {
      const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number];
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
  }
  if (a.x !== undefined && a.width !== undefined) {
    return { x: Number(a.x), y: Number(a.y), width: Number(a.width), height: Number(a.height) };
  }
  if (a.frame) {
    const n = a.frame.match(/-?\d+(\.\d+)?/g)?.map(Number);
    if (n && n.length >= 4) return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
  }
  return null;
}

const ANDROID_ROLES: Record<string, string> = {
  Button: 'button',
  ImageButton: 'button',
  EditText: 'textbox',
  AutoCompleteTextView: 'textbox',
  CheckBox: 'checkbox',
  Switch: 'switch',
  ToggleButton: 'switch',
  RadioButton: 'radio',
  ImageView: 'image',
  TextView: 'text',
  Spinner: 'combobox',
  SeekBar: 'slider',
  ProgressBar: 'progressbar',
  TabWidget: 'tablist',
  WebView: 'webview',
};

const APPLE_ROLES: Record<string, string> = {
  Button: 'button',
  StaticText: 'text',
  TextField: 'textbox',
  SecureTextField: 'password',
  TextView: 'textbox',
  SearchField: 'searchbox',
  Switch: 'switch',
  Toggle: 'switch',
  CheckBox: 'checkbox',
  RadioButton: 'radio',
  Link: 'link',
  Image: 'image',
  Cell: 'cell',
  Tab: 'tab',
  TabBar: 'tablist',
  NavigationBar: 'navigation',
  Alert: 'alert',
  Sheet: 'dialog',
  Dialog: 'dialog',
  PopUpButton: 'combobox',
  ComboBox: 'combobox',
  MenuItem: 'menuitem',
  MenuBarItem: 'menuitem',
  Slider: 'slider',
  Stepper: 'spinbutton',
  SegmentedControl: 'tablist',
  Heading: 'heading',
  Window: 'window',
};

const INTERACTIVE = new Set([
  'button',
  'textbox',
  'password',
  'searchbox',
  'checkbox',
  'switch',
  'radio',
  'link',
  'combobox',
  'menuitem',
  'slider',
  'spinbutton',
  'tab',
  'cell',
]);

interface Described {
  role: string;
  name: string;
  value: string | null;
  editable: boolean;
  interactive: boolean;
  visible: boolean;
  checked: boolean | null;
  disabled: boolean;
  focused: boolean;
  scrollable: boolean;
  selector: string | null;
}

const XCUI_NAMES: Record<string, string> = {
  '_XCUI:CloseWindow': 'Close window',
  '_XCUI:MinimizeWindow': 'Minimize window',
  '_XCUI:FullScreenWindow': 'Full screen',
  '_XCUI:ZoomWindow': 'Zoom window',
};

function describe(n: SourceNode, platform: Platform): Described {
  const a = n.attrs;
  if (platform === 'android') {
    const cls = (a.class ?? n.tag).split('.').pop() ?? '';
    const clickable = a.clickable === 'true' || a['long-clickable'] === 'true';
    let role = ANDROID_ROLES[cls] ?? (clickable ? 'button' : 'view');
    if (a.password === 'true') role = 'password';
    const editable = role === 'textbox' || role === 'password';
    const text = a.text ?? '';
    const desc = a['content-desc'] ?? '';
    const name = (editable ? desc || a.hint || '' : text || desc || a.hint || '').trim();
    const resId = a['resource-id'] ?? '';
    return {
      role,
      name: name || (resId ? resId.split('/').pop()! : ''),
      value: editable ? (a.password === 'true' ? (text ? '••••' : '') : text) : null,
      editable,
      interactive: clickable || editable || a.checkable === 'true' || a.scrollable === 'true',
      visible: a.displayed !== 'false',
      checked: a.checkable === 'true' ? a.checked === 'true' : null,
      disabled: a.enabled === 'false',
      focused: a.focused === 'true',
      scrollable: a.scrollable === 'true',
      selector: desc ? `~${desc}` : resId ? `id=${resId}` : null,
    };
  }
  const type = (a.type ?? n.tag).replace(/^XCUIElementType/, '');
  const role = APPLE_ROLES[type] ?? type.toLowerCase();
  const editable = ['textbox', 'password', 'searchbox'].includes(role);
  const label = a.label || a.title || '';
  const ident = a.name || a.identifier || '';
  const value = a.value ?? '';
  const raw = (
    label ||
    (editable ? a.placeholderValue || ident : ident) ||
    (role === 'text' ? value : '')
  ).trim();
  // Mac2 names the window buttons "_XCUI:CloseWindow" etc.
  const name = XCUI_NAMES[raw] ?? raw;
  return {
    role,
    name,
    value:
      editable || role === 'switch' || role === 'checkbox' || role === 'slider'
        ? role === 'password' && value
          ? '••••'
          : value
        : null,
    editable,
    interactive: INTERACTIVE.has(role),
    visible: a.visible !== 'false' && a.isVisible !== 'false',
    checked: role === 'switch' || role === 'checkbox' ? value === '1' || value === 'true' : null,
    disabled: a.enabled === 'false',
    focused: a.focused === 'true' || a.hasFocus === 'true',
    scrollable: role === 'scrollview' || role === 'table' || role === 'collectionview',
    selector: ident ? `~${ident}` : null,
  };
}

export interface AppSnapshot {
  text: string;
  elements: AppElement[];
}

export const MAX_APP_ELEMENTS = 300;

const q = (s: string) => JSON.stringify(s.length > 160 ? `${s.slice(0, 160)}…` : s);

/** Builds the agent's snapshot. `screen` is the visible area; elements fully outside it are marked offscreen. */
export function formatAppSnapshot(
  rootNode: SourceNode | null,
  platform: Platform,
  gen: number,
  header: string,
  screen: { width: number; height: number } | null,
): AppSnapshot {
  const lines = [header];
  const elements: AppElement[] = [];
  // name|frame -> index in elements (lines are offset by the header)
  const seen = new Map<string, number>();
  // `label`: the name of the nearest listed ancestor. A text that only repeats it (an iOS cell's button and
  // its label) adds a line without adding anything to act on.
  const walk = (n: SourceNode, label: string) => {
    if (elements.length >= MAX_APP_ELEMENTS) return;
    const d = describe(n, platform);
    const r = frame(n.attrs);
    const sized = r && r.width > 1 && r.height > 1;
    const last = elements[elements.length - 1];
    const inside = (o: AppElement['rect']) =>
      !!r && r.x >= o.x && r.y >= o.y && r.x + r.width <= o.x + o.width && r.y + r.height <= o.y + o.height;
    const echo =
      d.role === 'text' &&
      !d.interactive &&
      d.name !== '' &&
      (d.name === label || (!!last && last.interactive && last.name === d.name && inside(last.rect)));
    const listed = Boolean(d.visible && sized && (d.name || d.interactive || d.editable) && !echo);
    if (listed && r) {
      // Containers repeat their only child's label on iOS/macOS: keep one line per label and frame,
      // preferring the element that can be acted on.
      const dup = `${d.name}|${r.x},${r.y},${r.width},${r.height}`;
      const prev = seen.get(dup);
      const replace = prev !== undefined && d.interactive && !elements[prev]!.interactive;
      if (prev === undefined || replace) {
        const index = replace ? prev : elements.length;
        const ref = `e${gen}-${index + 1}`;
        const offscreen =
          !!screen &&
          (r.y + r.height <= 0 || r.y >= screen.height || r.x + r.width <= 0 || r.x >= screen.width);
        elements[index] = {
          ref,
          role: d.role,
          name: d.name,
          value: d.value,
          editable: d.editable,
          interactive: d.interactive,
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
          rect: r,
          xpath: n.xpath,
          selector: d.selector ?? n.xpath,
        };
        seen.set(dup, index);
        let s = `[${ref}] ${d.role} ${q(d.name)}`;
        if (d.value !== null) s += ` value=${q(d.value)}`;
        if (d.checked !== null) s += d.checked ? ' checked' : ' unchecked';
        if (d.disabled) s += ' disabled';
        if (d.focused) s += ' focused';
        if (d.scrollable) s += ' scrollable';
        if (offscreen) s += ' offscreen';
        lines[index + 1] = s;
      }
    }
    for (const c of n.children) walk(c, listed && d.name ? d.name : label);
  };
  if (rootNode) walk(rootNode, '');
  if (!elements.length)
    lines.push('(no visible elements: the screen may still be loading; wait_for or snapshot again)');
  if (elements.length >= MAX_APP_ELEMENTS)
    lines.push(`[truncated at ${MAX_APP_ELEMENTS} elements — scroll to see more]`);
  return { text: lines.join('\n'), elements };
}

/** All visible texts of a source (for text_visible / wait_for). */
export function visibleTexts(rootNode: SourceNode | null, platform: Platform): string[] {
  const out: string[] = [];
  const walk = (n: SourceNode) => {
    const d = describe(n, platform);
    if (d.visible) {
      const a = n.attrs;
      // One element often carries the same text in several attributes (macOS: label, title and value):
      // count it once, so "N matches" means N places on screen.
      const own = new Set([a.text, a['content-desc'], a.label, a.name, a.value, a.title, a.hint]);
      for (const v of own) if (v) out.push(v);
    }
    n.children.forEach(walk);
  };
  if (rootNode) walk(rootNode);
  return out;
}

/**
 * Visible elements of a role (element_count), counted over the elements the snapshot lists: iOS and macOS
 * nest a container and its text with the same label and frame, which the snapshot shows once.
 */
export function countRole(
  rootNode: SourceNode | null,
  platform: Platform,
  role: string,
  name?: string,
): number {
  const r = role.toLowerCase();
  return formatAppSnapshot(rootNode, platform, 0, '', null).elements.filter(
    (e) => e.role === r && (!name || e.name.includes(name)),
  ).length;
}

/** Ref bookkeeping, same contract as the web RefTracker: refs are valid only for the latest snapshot. */
export class AppRefs {
  private gen = 0;
  private valid = false;
  private map = new Map<string, AppElement>();

  next(): number {
    this.gen += 1;
    return this.gen;
  }

  set(elements: AppElement[]) {
    this.map = new Map(elements.map((e) => [e.ref, e]));
    this.valid = true;
  }

  invalidate() {
    this.valid = false;
  }

  element(ref: string): AppElement {
    const m = /^e(\d+)-(\d+)$/.exec(ref);
    if (!m || Number(m[1]) !== this.gen || !this.valid) throw new StaleRefError(ref);
    const el = this.map.get(ref);
    if (!el) throw new Error(`unknown ref ${ref}`);
    return el;
  }
}
