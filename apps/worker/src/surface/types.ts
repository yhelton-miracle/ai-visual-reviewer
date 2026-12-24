import type { ClientMessage, FrameMeta, Platform } from '@air/shared';

/**
 * Phase 10: what the agent drives. A web page (Playwright) and a native app (Appium) look the same to
 * the tool layer: a text snapshot with refs, actions on refs, screenshots and deterministic checks.
 */
export interface SurfaceElement {
  ref: string;
  role: string;
  name: string;
}

export type CheckKind =
  'text_visible' | 'element_visible' | 'element_value' | 'url_matches' | 'element_count';

export interface CheckOutcome {
  pass: boolean;
  actual: string;
  /** Stable locator for spec generation (Playwright expression on the web, Appium selector in apps). */
  locator: string | null;
}

/** The mutating tools a surface performs (the gate, recording and evidence stay in the tool layer). */
export type SurfaceAction =
  | { tool: 'navigate'; path: string }
  | { tool: 'click'; el: SurfaceElement }
  | { tool: 'fill'; el: SurfaceElement; value: string; secret: boolean }
  | { tool: 'select_option'; el: SurfaceElement; value: string }
  | { tool: 'press_key'; key: string }
  | { tool: 'hover'; el: SurfaceElement }
  /** `el`: scroll inside that element (a carousel, a list) instead of the whole page/screen. */
  | { tool: 'scroll'; direction: ScrollDirection; amount: number; el?: SurfaceElement };

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

export interface Surface {
  readonly platform: Platform;
  /** Settles, then returns a fresh text snapshot (refs from earlier snapshots become stale). */
  snapshot(): Promise<string>;
  /** Element of the most recent snapshot. Throws StaleRefError when the ref is from an older one. */
  element(ref: string): SurfaceElement;
  /** JPEG, or null when the surface can't take one right now. */
  screenshot(quality?: number): Promise<Buffer | null>;
  highlight(ref: string | null, label: string, approval: boolean): Promise<void>;
  clearHighlight(): Promise<void>;
  locatorFor(el: SurfaceElement): Promise<string | null>;
  /** Current URL (web) or screen identifier (apps), recorded with each action. */
  location(): string;
  /** A navigation the surface refused since the last call (web origin guard). */
  takeBlockedNavigation(): string | null;
  /** Throws with a short message when the action fails. */
  perform(action: SurfaceAction): Promise<void>;
  /** Waits for the UI to settle after an action. */
  settle(afterTool: string): Promise<void>;
  waitForText(text: string, timeoutMs: number): Promise<boolean>;
  wait(ms: number): Promise<void>;
  check(
    kind: CheckKind,
    input: { ref?: string; role?: string; name?: string; expected: string },
  ): Promise<CheckOutcome>;
  /** Drops refs (e.g. after a human takeover changed the screen). */
  invalidate(): void;
}

type InputMsg = Extract<ClientMessage, { type: 'input.mouse' | 'input.wheel' | 'input.key' }>;

export interface LiveSink {
  frame(jpeg: Uint8Array): void;
  meta(meta: FrameMeta): void;
}

/** Live view + takeover input for the dashboard (§5.10–5.11). */
export interface LiveFeed {
  setWatching(watching: boolean): void;
  input(msg: InputMsg): Promise<void>;
  dispose(): Promise<void>;
}

/** One per run: the browser, or the device and app. */
export interface RunSession {
  readonly platform: Platform;
  start(): Promise<void>;
  newScenario(key: string): Promise<Surface>;
  closeScenario(s: Surface): Promise<{ tracePath: string | null; videoPath: string | null }>;
  /** The surface the agent currently drives (null between scenarios). */
  readonly currentSurface: Surface | null;
  live(sink: LiveSink): LiveFeed;
  close(opts?: { keepArtifacts?: boolean }): Promise<void>;
}
