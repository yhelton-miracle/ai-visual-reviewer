import type { CDPSession } from 'playwright';
import type { ClientMessage, FrameMeta } from '@air/shared';
import type { BrowserSession, ScenarioPage } from './session.ts';
import type { LiveFeed, LiveSink } from '../surface/types.ts';

export type { LiveSink };
type InputMsg = Extract<ClientMessage, { type: 'input.mouse' | 'input.wheel' | 'input.key' }>;

const MOUSE_TYPE = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' } as const;

/**
 * Streams the current scenario page over CDP (§5.10) and replays human takeover input (§5.11).
 * One CDP session per page; re-attaches when the session switches scenario pages. The screencast only
 * runs while someone is watching.
 */
export class LiveView implements LiveFeed {
  private cdp: CDPSession | null = null;
  private sp: ScenarioPage | null = null;
  private watching = false;
  private streaming = false;
  private lastMeta = '';
  private unsubscribe: () => void;
  private readonly sink: LiveSink;
  private attachQueue: Promise<void> = Promise.resolve();

  constructor(session: BrowserSession, sink: LiveSink) {
    this.sink = sink;
    this.unsubscribe = session.onPage((sp) => {
      this.attachQueue = this.attachQueue.then(() => this.attach(sp)).catch(() => undefined);
    });
    if (session.current) void this.attach(session.current);
  }

  /** Viewer count changed. */
  setWatching(watching: boolean) {
    this.watching = watching;
    void this.sync();
  }

  private async attach(sp: ScenarioPage | null) {
    if (this.cdp) {
      await this.cdp.detach().catch(() => undefined);
      this.cdp = null;
      this.streaming = false;
    }
    this.sp = sp;
    if (!sp) return;
    const cdp = await sp.context.newCDPSession(sp.page);
    this.cdp = cdp;
    cdp.on('Page.screencastFrame', (ev) => {
      // Always ack, or Chromium stops sending frames.
      void cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => undefined);
      const m = ev.metadata;
      const meta: FrameMeta = {
        deviceWidth: m.deviceWidth,
        deviceHeight: m.deviceHeight,
        pageScaleFactor: m.pageScaleFactor,
        offsetTop: m.offsetTop,
      };
      const key = JSON.stringify(meta);
      if (key !== this.lastMeta) {
        this.lastMeta = key;
        this.sink.meta(meta);
      }
      this.sink.frame(Buffer.from(ev.data, 'base64'));
    });
    await this.sync();
  }

  private async sync() {
    const cdp = this.cdp;
    if (!cdp) return;
    try {
      if (this.watching && !this.streaming) {
        this.streaming = true;
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 60,
          maxWidth: 1280,
          maxHeight: 800,
          everyNthFrame: 1,
        });
      } else if (!this.watching && this.streaming) {
        this.streaming = false;
        await cdp.send('Page.stopScreencast');
      }
    } catch {
      this.streaming = false;
    }
  }

  /** Replays one takeover input event on the current page. The caller checks the gate is in takeover. */
  async input(msg: InputMsg): Promise<void> {
    const cdp = this.cdp;
    if (!cdp || !this.sp) return;
    switch (msg.type) {
      case 'input.mouse':
        await cdp.send('Input.dispatchMouseEvent', {
          type: MOUSE_TYPE[msg.kind],
          x: msg.x,
          y: msg.y,
          button: msg.button,
          clickCount: msg.clickCount,
          buttons: msg.kind === 'down' || (msg.kind === 'move' && msg.button !== 'none') ? 1 : 0,
        });
        return;
      case 'input.wheel':
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: msg.x,
          y: msg.y,
          deltaX: msg.deltaX,
          deltaY: msg.deltaY,
        });
        return;
      case 'input.key': {
        const base = {
          key: msg.key,
          code: msg.code,
          modifiers: msg.modifiers,
          windowsVirtualKeyCode: virtualKeyCode(msg.key),
        };
        if (msg.kind === 'down') {
          // keyDown with text inserts the character; editing keys go without text.
          await cdp.send('Input.dispatchKeyEvent', {
            type: msg.text ? 'keyDown' : 'rawKeyDown',
            ...base,
            ...(msg.text ? { text: msg.text } : {}),
          });
        } else {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        }
        return;
      }
    }
  }

  async dispose() {
    this.unsubscribe();
    await this.cdp?.detach().catch(() => undefined);
    this.cdp = null;
  }
}

const VK: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Escape: 27,
  ' ': 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
  Meta: 91,
};

function virtualKeyCode(key: string): number | undefined {
  if (VK[key] !== undefined) return VK[key];
  if (key.length === 1) {
    const c = key.toUpperCase().charCodeAt(0);
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90)) return c;
  }
  return undefined;
}
