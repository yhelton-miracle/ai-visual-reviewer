// Phase 9.6: the browser must not become a proxy into the worker's network. Every request (page loads,
// fetch/XHR, images, websockets upgrade) to a host that resolves to a private, loopback, link-local or
// metadata address is aborted, unless private previews are allowed (local dev, self-hosted on a LAN).
import { lookup } from 'node:dns/promises';
import type { BrowserContext } from 'playwright';
import { isPrivateAddress, type HostLookup } from '@air/shared';

const nodeLookup: HostLookup = async (h) => (await lookup(h, { all: true })).map((a) => a.address);

export class NetGuard {
  private cache = new Map<string, Promise<boolean>>();
  private readonly resolve: HostLookup;
  constructor(resolve: HostLookup = nodeLookup) {
    this.resolve = resolve;
  }

  /** True when the URL may be fetched: non-network schemes pass, http(s)/ws(s) hosts must be public. */
  async allows(url: string): Promise<boolean> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (!/^(https?|wss?):$/.test(u.protocol)) return true; // data:, blob:, about: never leave the browser
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    let p = this.cache.get(host);
    if (!p) {
      p = (async () => {
        if (host === 'localhost' || host.endsWith('.localhost')) return false;
        const literal = /^[\d.]+$/.test(host) || host.includes(':');
        try {
          const addrs = literal ? [host] : await this.resolve(host);
          return addrs.length > 0 && !addrs.some(isPrivateAddress);
        } catch {
          return true; // unresolvable: the browser's own request fails anyway
        }
      })();
      this.cache.set(host, p);
    }
    return p;
  }

  /**
   * Installs the guard on a context. Registered before the navigation guard's route, so Playwright runs it
   * last (routes run in reverse order); it only aborts, otherwise `fallback()`s to earlier handlers.
   */
  async install(context: BrowserContext, onBlock?: (url: string) => void): Promise<void> {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (await this.allows(url)) return route.fallback();
      onBlock?.(url);
      return route.abort('blockedbyclient');
    });
  }
}
