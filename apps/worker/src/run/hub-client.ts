import WebSocket from 'ws';
import { encodeFrame, HubToWorkerMessage, RelayedClientMessage, type ServerMessage } from '@air/shared';
import type { RunController, RunSink } from './controller.ts';

export interface HubClientOptions {
  orchestratorUrl: string; // http(s)://… — converted to ws(s)://
  runId: string;
  token: string;
  log?: (msg: string) => void;
}

/**
 * Outbound WebSocket from the worker to the orchestrator hub (§2.1). Relays server messages and frames
 * out, viewer commands in. Reconnects with backoff; on reconnect sends a fresh snapshot.
 */
export class HubClient implements RunSink {
  private ws: WebSocket | null = null;
  private ctl: RunController | null = null;
  private closed = false;
  private attempt = 0;
  private seq = 0;
  private readonly opts: HubClientOptions;
  /** Viewer-count changes (to start/stop the screencast). */
  onViewers: ((n: number) => void) | null = null;

  constructor(opts: HubClientOptions) {
    this.opts = opts;
  }

  get url(): string {
    const u = new URL(`/ws/worker/${this.opts.runId}`, this.opts.orchestratorUrl.replace(/^http/, 'ws'));
    u.searchParams.set('token', this.opts.token);
    return u.toString();
  }

  /** Connects and resolves once the first connection is open (rejects if it fails). */
  connect(ctl: RunController): Promise<void> {
    this.ctl = ctl;
    return new Promise((resolve, reject) => {
      let first = true;
      const open = () => {
        const ws = new WebSocket(this.url);
        this.ws = ws;
        ws.on('open', () => {
          this.attempt = 0;
          this.opts.log?.('connected to hub');
          ctl.sendSnapshot();
          if (first) {
            first = false;
            resolve();
          }
        });
        ws.on('message', (data, isBinary) => {
          if (isBinary) return;
          this.onMessage(String(data));
        });
        ws.on('close', (code, reason) => {
          if (this.ws === ws) this.ws = null;
          if (first) {
            first = false;
            reject(new Error(`hub refused the worker connection (${code} ${String(reason)})`));
            return;
          }
          if (this.closed) return;
          if (code >= 4400 && code < 4500) {
            this.opts.log?.(`hub closed the connection: ${code} ${String(reason)} — not retrying`);
            return;
          }
          const delay = Math.min(15_000, 500 * 2 ** this.attempt++);
          this.opts.log?.(`hub connection lost; retrying in ${delay} ms`);
          setTimeout(() => !this.closed && open(), delay);
        });
        ws.on('error', () => undefined); // 'close' follows
      };
      open();
    });
  }

  private onMessage(text: string) {
    const ctl = this.ctl;
    if (!ctl) return;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const meta = HubToWorkerMessage.safeParse(raw);
    if (meta.success) {
      if (meta.data.type === 'viewers.count') {
        ctl.setViewers(meta.data.count);
        this.onViewers?.(meta.data.count);
      } else ctl.sendSnapshot();
      return;
    }
    const cmd = RelayedClientMessage.safeParse(raw);
    if (!cmd.success || cmd.data.message.runId !== ctl.runId) return;
    void ctl
      .handle(cmd.data.actor, cmd.data.message)
      .catch((e: unknown) => this.opts.log?.(`command failed: ${String(e)}`));
  }

  send(msg: ServerMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  frame(jpeg: Uint8Array): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 4 * 1024 * 1024) return; // hub is slow; drop the frame
    ws.send(encodeFrame(this.seq++, jpeg), { binary: true });
  }

  close() {
    this.closed = true;
    this.ws?.close(1000, 'run finished');
  }
}
