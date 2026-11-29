/**
 * Lazily started, isolated headless Chromium for Penpot renders.
 *
 * Isolation: every context routes all requests; only the Penpot instance
 * origin (under its base path) is reachable. The personal access token is
 * added as `Authorization: Token …` to same-origin `api/` and `assets/`
 * requests only. WebSockets are closed, service workers blocked. Penpot's
 * Google fonts come through its own `/internal/gfonts/` proxy, so no third
 * party host is needed. Storage redirects (S3 presigned URLs) are followed
 * out of band, without credentials, and handed back as same-origin
 * responses.
 *
 * Speed: one pre-loaded ("warm") `render.html?route=none` page per context,
 * so a render only pays for the page data, fonts and drawing; and an
 * in-memory cache of immutable responses (font files, stored assets,
 * versioned build files, the wasm binary after revalidation).
 */
import { createHash } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import {
  cachePolicyFor,
  classifyRequest,
  PenpotRenderError,
  type CachePolicy,
  type PenpotLocation,
} from './plan.ts';
import { callInPage, MODULE_READY_SOURCE } from './page-scripts.ts';

/** Same flag Penpot's exporter launches Chromium with: fractional glyph advances. */
const CHROMIUM_ARGS = ['--font-render-hinting=none'];
const VIEWPORT = { width: 1920, height: 1080 };
/** Close the browser after this long without renders. */
const IDLE_CLOSE_MS = 5 * 60_000;
const MAX_CONTEXTS = 4;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const WARM_TIMEOUT_MS = 60_000;
/** Hides shadow-cljs' hot-reload HUD (development frontends only). */
const HIDE_DEV_HUD_SOURCE = `(() => {
  const add = () => {
    const s = document.createElement('style');
    s.textContent = '#shadow-connection-error, #shadow-hud-container, #shadow-hud-loading-container { display: none !important; }';
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.documentElement) add();
  else document.addEventListener('DOMContentLoaded', add, { once: true });
})();`;

interface CachedResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  validator: string;
}

class ResponseCache {
  private entries = new Map<string, CachedResponse>();
  private bytes = 0;

  get(url: string): CachedResponse | undefined {
    const hit = this.entries.get(url);
    if (hit) {
      // Refresh recency.
      this.entries.delete(url);
      this.entries.set(url, hit);
    }
    return hit;
  }

  set(url: string, entry: CachedResponse): void {
    if (entry.body.length > MAX_CACHE_BYTES / 2) return;
    this.delete(url);
    this.entries.set(url, entry);
    this.bytes += entry.body.length;
    for (const [key, value] of this.entries) {
      if (this.bytes <= MAX_CACHE_BYTES) break;
      this.entries.delete(key);
      this.bytes -= value.body.length;
    }
  }

  delete(url: string): void {
    const prev = this.entries.get(url);
    if (!prev) return;
    this.bytes -= prev.body.length;
    this.entries.delete(url);
  }
}

function validatorOf(headers: Record<string, string>): string {
  return [
    headers['etag'] ?? '',
    headers['last-modified'] ?? '',
    headers['content-length'] ?? '',
  ].join('|');
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const STRIP_ON_REDIRECT = new Set(['authorization', 'cookie', 'x-client']);

export interface AcquiredPage {
  page: Page;
  /** True when the page was pre-loaded and only needs the render to be triggered. */
  warm: boolean;
}

/** One browser context per (instance, token, device pixel ratio). */
export class RenderContext {
  private warmPage: Promise<Page> | null = null;
  private readonly cache = new ResponseCache();
  private closed = false;

  constructor(
    readonly context: BrowserContext,
    readonly loc: PenpotLocation,
    private readonly token: string,
    readonly dpr: number,
  ) {}

  async install(): Promise<void> {
    await this.context.route('**/*', (route) => this.handle(route));
    await this.context.routeWebSocket(/.*/, (ws) => {
      void ws.close({ code: 1008, reason: 'blocked by penpot-tools render isolation' });
    });
    // Development frontends (shadow-cljs) show a hot-reload HUD that, with the
    // websocket blocked above, keeps saying "Reconnecting…" over the render.
    await this.context.addInitScript(HIDE_DEV_HUD_SOURCE);
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const url = req.url();
    const policy = classifyRequest(url, this.loc);
    if (policy === 'block') {
      await route.abort('blockedbyclient').catch(() => undefined);
      return;
    }
    try {
      const headers =
        policy === 'auth'
          ? { ...req.headers(), authorization: `Token ${this.token}` }
          : req.headers();
      const cachePolicy: CachePolicy =
        req.method() === 'GET' ? cachePolicyFor(url, this.loc) : 'none';
      if (cachePolicy !== 'none') {
        const hit = this.cache.get(url);
        if (hit && cachePolicy === 'revalidate') {
          const head = await route.fetch({ method: 'HEAD', headers, maxRedirects: 0 });
          if (head.ok() && validatorOf(head.headers()) === hit.validator) {
            await route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
            return;
          }
          this.cache.delete(url);
        } else if (hit) {
          await route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
          return;
        }
      }
      if (cachePolicy === 'none' && !this.isAssetUrl(url)) {
        await route.continue(policy === 'auth' ? { headers } : undefined);
        return;
      }
      // Assets (may redirect to object storage) and cacheable responses:
      // fetch out of band so a redirect never carries the credentials.
      let response = await route.fetch({ headers, maxRedirects: 0 });
      let current = url;
      for (let hop = 0; hop < 3 && REDIRECTS.has(response.status()); hop++) {
        const location = response.headers()['location'];
        if (!location) break;
        const next = new URL(location, current);
        if (next.protocol !== 'https:' && next.protocol !== 'http:') break;
        const clean = Object.fromEntries(
          Object.entries(req.headers()).filter(([k]) => !STRIP_ON_REDIRECT.has(k.toLowerCase())),
        );
        current = next.toString();
        response = await route.fetch({ url: current, headers: clean, maxRedirects: 0 });
      }
      const body = await response.body();
      const resHeaders = { ...response.headers() };
      delete resHeaders['content-encoding'];
      delete resHeaders['content-length'];
      delete resHeaders['location'];
      delete resHeaders['set-cookie'];
      if (cachePolicy !== 'none' && response.status() === 200) {
        this.cache.set(url, {
          status: 200,
          headers: resHeaders,
          body,
          validator: validatorOf(response.headers()),
        });
      }
      await route.fulfill({ status: response.status(), headers: resHeaders, body });
    } catch {
      await route.abort('failed').catch(() => undefined);
    }
  }

  private isAssetUrl(url: string): boolean {
    try {
      return new URL(url).pathname.startsWith(`${this.loc.basePath}assets/`);
    } catch {
      return false;
    }
  }

  /** A page ready to render: the pre-loaded one if available, else a fresh one. */
  async acquire(): Promise<AcquiredPage> {
    const pending = this.warmPage;
    this.warmPage = null;
    if (pending) {
      const page = await pending.catch(() => null);
      if (page && !page.isClosed()) return { page, warm: true };
    }
    return { page: await this.context.newPage(), warm: false };
  }

  /** Pre-load the next page in the background (no-op if one is on its way). */
  prewarm(): void {
    if (this.closed || this.warmPage) return;
    const p = this.loadWarmPage();
    this.warmPage = p;
    p.catch(() => {
      if (this.warmPage === p) this.warmPage = null;
    });
  }

  /** Wait for the background page, if any. Resolves to whether one is ready. */
  async whenWarm(): Promise<boolean> {
    const p = this.warmPage;
    if (!p) return false;
    return p.then(
      () => true,
      () => false,
    );
  }

  private async loadWarmPage(): Promise<Page> {
    const page = await this.context.newPage();
    try {
      const res = await page.goto(`${this.loc.renderUrl}?route=none`, {
        waitUntil: 'load',
        timeout: WARM_TIMEOUT_MS,
      });
      if (!res || !res.ok()) throw new Error(`render.html → HTTP ${res?.status() ?? '?'}`);
      const ready = await callInPage(page, MODULE_READY_SOURCE);
      if (!ready) throw new Error('render module not ready');
      return page;
    } catch (err) {
      await page.close().catch(() => undefined);
      throw err;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const pending = this.warmPage;
    this.warmPage = null;
    await pending?.then((p) => p.close()).catch(() => undefined);
    await this.context.close().catch(() => undefined);
  }
}

function tokenKey(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

class RenderBrowser {
  private browser: Promise<Browser> | null = null;
  private contexts = new Map<string, Promise<RenderContext>>();
  private idleTimer: NodeJS.Timeout | null = null;
  private active = 0;

  private launch(): Promise<Browser> {
    if (!this.browser) {
      const launching: Promise<Browser> = chromium
        .launch({ headless: true, args: CHROMIUM_ARGS })
        .then((b) => {
          b.on('disconnected', () => {
            if (this.browser === launching) {
              this.browser = null;
              this.contexts.clear();
            }
          });
          return b;
        })
        .catch((err: unknown) => {
          if (this.browser === launching) this.browser = null;
          throw new PenpotRenderError(
            'browser-unavailable',
            `Could not start headless Chromium (run \`pnpm exec playwright install chromium\`): ${
              err instanceof Error ? err.message : String(err)
            }`,
            { cause: err },
          );
        });
      this.browser = launching;
    }
    return this.browser;
  }

  /** Start Chromium if needed; throws `browser-unavailable` when it cannot. */
  async ensureStarted(): Promise<void> {
    this.begin();
    try {
      await this.launch();
    } finally {
      this.end();
    }
  }

  async context(loc: PenpotLocation, token: string, dpr: number): Promise<RenderContext> {
    const key = `${loc.origin}${loc.basePath}|${tokenKey(token)}|${dpr}`;
    let entry = this.contexts.get(key);
    if (entry) {
      // Refresh recency.
      this.contexts.delete(key);
      this.contexts.set(key, entry);
      return entry;
    }
    const created = (async () => {
      const browser = await this.launch();
      const context = await browser.newContext({
        viewport: VIEWPORT,
        deviceScaleFactor: dpr,
        serviceWorkers: 'block',
        acceptDownloads: false,
        locale: 'en-US',
      });
      const rc = new RenderContext(context, loc, token, dpr);
      await rc.install();
      return rc;
    })();
    entry = created;
    created.catch(() => {
      if (this.contexts.get(key) === created) this.contexts.delete(key);
    });
    this.contexts.set(key, created);
    // Keep the most recently used contexts only.
    while (this.contexts.size > MAX_CONTEXTS) {
      const [oldestKey, oldest] = this.contexts.entries().next().value!;
      this.contexts.delete(oldestKey);
      void oldest.then((c) => c.close()).catch(() => undefined);
    }
    return entry;
  }

  /** Mark a render in progress; the browser is not closed while any runs. */
  begin(): void {
    this.active++;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  end(): void {
    this.active = Math.max(0, this.active - 1);
    if (this.active > 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
    this.idleTimer.unref();
  }

  async close(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const contexts = [...this.contexts.values()];
    this.contexts.clear();
    const browser = this.browser;
    this.browser = null;
    await Promise.all(contexts.map((c) => c.then((rc) => rc.close()).catch(() => undefined)));
    await browser?.then((b) => b.close()).catch(() => undefined);
  }
}

export const renderBrowser = new RenderBrowser();
