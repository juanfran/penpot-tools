/**
 * The oracle for component conformance: the real Penpot workspace, driven
 * headlessly. We load Penpot's own editor page in Chromium (auth: the
 * personal access token injected as `Authorization: Token …` on same-origin
 * `api/` and `assets/` requests), dispatch the editor's own events
 * (`app.main.data.workspace.libraries/instantiate-component`, …) on its
 * store, wait until the editor has persisted the result, and then read the
 * file back over the RPC API. Whatever lands in the file is, by definition,
 * what Penpot writes for that operation.
 *
 * Nothing of Penpot is imported: we only load its page and call the
 * functions its development build exposes on `globalThis` (shadow-cljs
 * dev builds publish every namespace there). A release build does not, and
 * `OracleUnavailable` is thrown then; `pnpm penpot:docker dev-frontend` lays
 * a development build of the same release over a Docker instance.
 *
 * Playwright is not a dependency of this package: it is resolved from
 * `apps/mcp`. Test-only.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Renderer } from '../../testing/known-diffs.ts';

/** The instance refused a save of the editor (which then takes the edit back). */
export class EditorSaveRefused extends Error {
  constructor(details: string) {
    super(`the instance refused the editor's save: ${details}`);
    this.name = 'EditorSaveRefused';
  }
}

export class OracleUnavailable extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'OracleUnavailable';
  }
}

type Rec = Record<string, unknown>;

// Minimal structural types for the bits of Playwright we use.
interface PwRoute {
  request(): { url(): string; headers(): Record<string, string> };
  continue(o?: { headers?: Record<string, string> }): Promise<void>;
  abort(): Promise<void>;
}
interface PwPage {
  goto(url: string, o?: Rec): Promise<unknown>;
  evaluate<T>(fn: string | ((arg: never) => T), arg?: unknown): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  on(ev: string, cb: (x: never) => void): void;
  waitForResponse(
    match: (res: {
      url(): string;
      ok(): boolean;
      text(): Promise<string>;
    }) => boolean | Promise<boolean>,
    o?: { timeout?: number },
  ): Promise<unknown>;
  close(): Promise<void>;
}
interface PwContext {
  route(glob: string, cb: (r: PwRoute) => Promise<void>): Promise<void>;
  routeWebSocket?(re: RegExp, cb: (ws: { close(o?: Rec): Promise<void> }) => void): Promise<void>;
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(o?: Rec): Promise<PwContext>;
  close(): Promise<void>;
}

function loadPlaywright(): { chromium: { launch(o?: Rec): Promise<PwBrowser> } } {
  const mcp = new URL('../../../../../apps/mcp/package.json', import.meta.url);
  return createRequire(mcp)('playwright');
}

/**
 * How the oracle's editor lays out and renders: `wasm` (render-wasm, the
 * default), `svg` (the CLJS modifiers) or `profile` (whatever the team
 * features and the profile's renderer say). Env: PENPOT_ORACLE_RENDERER.
 */
export function oracleRenderer(env: Record<string, string | undefined> = process.env): Renderer {
  const r = env['PENPOT_ORACLE_RENDERER'] ?? 'wasm';
  if (r !== 'wasm' && r !== 'svg' && r !== 'profile')
    throw new Error(`PENPOT_ORACLE_RENDERER must be wasm, svg or profile (got ${r})`);
  return r;
}

export interface OracleOptions {
  baseUrl: string;
  token: string;
  teamId: string;
  /** Per-step deadline (ms). Default 30 s. */
  timeoutMs?: number;
}

/**
 * Helpers installed in the workspace page as `globalThis.__pt`. Written as a
 * string so nothing of it is type-checked against Penpot (it is Penpot's
 * runtime, not ours).
 */
const PAGE_HELPERS = String.raw`
(() => {
  const c = globalThis.cljs.core;
  const kw = (s) => c.keyword(s);
  const uuid = (s) => c.uuid(s);
  const set = (xs) => c.into(c.PersistentHashSet.EMPTY, c.js__GT_clj(xs));
  const oset = (xs) => xs.reduce((acc, x) => c.conj(acc, x), globalThis.app.common.data.ordered_set());
  const map = (o) => {
    let m = c.PersistentArrayMap.EMPTY;
    for (const [k, v] of Object.entries(o)) m = c.assoc(m, kw(k), v);
    return m;
  };
  const pt = (x, y) => globalThis.app.common.geom.point.point(x, y);
  const ns = (path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), globalThis);
  const state = () => c.deref(globalThis.app.main.store.state);
  const emit = (ev) => globalThis.app.main.store.emit_BANG_(ev);
  const toJs = (x) => c.clj__GT_js(x);
  const objects = () => globalThis.app.main.data.helpers.lookup_page_objects(state());
  const shape = (id) => toJs(c.get(objects(), uuid(id)));
  const ready = () => {
    try { return !!c.get(state(), kw('workspace-ready')); } catch (e) { return false; }
  };
  // debug.persistenceState is newer than some releases (2.19 has none): read
  // the same signals from the store then (status nil/:saved, empty queue, no crash).
  const persistence = () => {
    if (typeof globalThis.debug.persistenceState === 'function') return globalThis.debug.persistenceState();
    const st = state();
    const p = c.get(st, kw('persistence'));
    const status = p == null ? null : c.get(p, kw('status'));
    const queued = p == null ? 0 : c.count(c.get(p, kw('queue')));
    const crashed = c.get(st, kw('exception')) != null;
    const settled = status == null || c.name(status) === 'saved';
    return { status: status == null ? null : c.name(status), queued, crashed, clean: settled && queued === 0 && !crashed };
  };
  // A linked library is in the store as a summary first, without its data.
  const hasData = (id) => c.get(c.get(c.get(state(), kw('files')), uuid(id)), kw('data')) != null;
  /** What the editor has not finished, by layer id (2.19 on; older releases do not track it). */
  const pending = () => {
    let now = {};
    // a BehaviorSubject: answers at once
    ns('app.main.data.workspace.reflow')?.pending_shapes.subscribe((p) => { now = toJs(p); }).unsubscribe();
    return now;
  };
  // Layout, text measuring and component sync are done. A text whose content an
  // event changed directly waits (\`text-bridge\`) for a measurement that starts
  // only when the file is opened again: one that waits for nothing else in 1 s
  // is left to the test, which opens it.
  let bridged = {};
  const settled = () => {
    const waiting = Object.entries(pending()).filter(([, k]) => Object.keys(k).length);
    const now = Date.now();
    bridged = Object.fromEntries(waiting.map(([id]) => [id, bridged[id] ?? now]));
    if (waiting.some(([, k]) => Object.keys(k).some((n) => n !== 'text-bridge'))) {
      bridged = {};
      return false;
    }
    return Object.values(bridged).every((since) => now - since > 1000);
  };
  const commits = { n: 0, at: 0 };
  globalThis.beicon.v2.core.subs_BANG_((ev) => {
    if (globalThis.app.main.data.changes.commit_QMARK_(ev)) { commits.n++; commits.at = Date.now(); }
  }, globalThis.app.main.store.stream);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Penpot saves 3 s after the last commit, or at once on force-persist. That
  // also makes the editor commit the texts' position data: save until no
  // commit comes.
  const saveNow = async (timeout) => {
    const deadline = Date.now() + timeout;
    const until = async (done) => {
      while (!done()) {
        const st = { ...persistence(), settled: settled() };
        if (st.crashed) throw new Error('Penpot workspace crashed: ' + JSON.stringify(st));
        if (Date.now() > deadline) throw new Error('oracle: workspace never got clean: ' + JSON.stringify({ ...st, pending: pending() }));
        await sleep(20);
      }
    };
    commits.at = Date.now();
    bridged = {};
    for (;;) {
      await until(() => settled() && Date.now() - commits.at >= 300);
      const { n } = commits;
      emit(kw('app.main.data.persistence/force-persist'));
      await sleep(50);
      await until(() => commits.n !== n || (persistence().clean && settled()));
      if (commits.n === n) return;
    }
  };
  const validate = () => globalThis.debug.validate();
  globalThis.__pt = { c, kw, uuid, set, oset, map, pt, ns, state, emit, toJs, objects, shape, ready, persistence, hasData, saveNow, validate };
})();
`;

export class PenpotOracle {
  private browser: PwBrowser | null = null;
  private context: PwContext | null = null;
  private page: PwPage | null = null;
  readonly errors: string[] = [];
  /** Raw bodies (Transit) of every `update-file` the editor sent: what it writes, change by change. */
  readonly saves: string[] = [];
  private readonly base: string;
  private readonly timeout: number;

  constructor(private readonly opts: OracleOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.timeout = opts.timeoutMs ?? 30_000;
  }

  async start(): Promise<void> {
    const pw = loadPlaywright();
    this.browser = await pw.chromium.launch();
    this.context = await this.browser.newContext({
      viewport: { width: 1600, height: 1000 },
      // Release images send a CSP without 'unsafe-eval'; a development build
      // laid over one (scripts/penpot-dev-frontend.mjs) evaluates code.
      bypassCSP: true,
    });
    const origin = new URL(this.base).origin;
    await this.context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const headers = { ...req.headers() };
      if (/\/(api|assets)\//.test(url.pathname))
        headers['authorization'] = `Token ${this.opts.token}`;
      return route.continue({ headers });
    });
    // No notifications / live reload: the workspace works without them.
    await this.context.routeWebSocket?.(/.*/, (ws) => void ws.close({ code: 1008 }));
  }

  async stop(): Promise<void> {
    await this.page?.close().catch(() => undefined);
    await this.context?.close().catch(() => undefined);
    await this.browser?.close().catch(() => undefined);
    this.page = this.context = this.browser = null;
  }

  /**
   * Open (or reopen, dropping editor state) the workspace on a file/page, with
   * the data of the libraries it uses loaded: without it the editor's sync
   * changes nothing and still marks the library as synced.
   */
  async open(fileId: string, pageId: string): Promise<void> {
    if (!this.context) throw new Error('oracle not started');
    await this.page?.close().catch(() => undefined);
    const page = await this.context.newPage();
    this.page = page;
    page.on('pageerror', (e: Error) => this.errors.push(`pageerror: ${e.message.slice(0, 300)}`));
    page.on('request', (req: { url(): string; method(): string; postData(): string | null }) => {
      if (
        req.method() === 'POST' &&
        /\/api\/(rpc\/command\/|main\/methods\/)update-file/.test(req.url())
      ) {
        const body = req.postData();
        if (body) this.saves.push(body);
      }
    });
    const origin = new URL(this.base).origin;
    page.on('console', (m: { type(): string; text(): string; location(): { url: string } }) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      // Any origin: the notifications WebSocket we close ourselves, and
      // shadow-cljs / remote-error noise of a development build.
      if (/WebSocket|shadow-cljs|remote-error/i.test(t)) return;
      // Cross-origin only: requests we abort ourselves (fonts CDN, …), which
      // Chromium reports at the failed resource's URL; same-origin ones are
      // the instance's and stay errors.
      const crossOrigin = !sameOrigin(m.location().url, origin);
      if (
        crossOrigin &&
        (t.startsWith('Failed to load resource:') || /ERR_CERT|favicon|net::ERR_ABORTED/i.test(t))
      )
        return;
      this.errors.push(`console: ${t.slice(0, 300)}`);
    });
    // `wasm=true|false` overrides the team features and the profile's
    // renderer. Releases with the `render-switch` flag (on by default) default
    // a profile to the SVG renderer, which lays out with the CLJS modifiers;
    // the engine lays out like the renderer a write resolves
    // (docs/write-engine.md#which-layout-the-editor-runs).
    const renderer = oracleRenderer();
    const wasm = renderer === 'profile' ? '' : `&wasm=${renderer === 'wasm'}`;
    await page.goto(
      `${this.base}/#/workspace?team-id=${this.opts.teamId}&file-id=${fileId}&page-id=${pageId}${wasm}`,
    );
    const deadline = Date.now() + this.timeout * 2;
    for (;;) {
      const ok = await page.evaluate(
        `(() => { try { return !!(globalThis.cljs && globalThis.app && globalThis.app.main && globalThis.debug); } catch (e) { return false; } })()`,
      );
      if (ok) {
        await page.evaluate(PAGE_HELPERS);
        if (await page.evaluate<boolean>('globalThis.__pt.ready()')) break;
      }
      if (Date.now() > deadline)
        throw new OracleUnavailable(
          'Penpot workspace did not become ready (release build or auth failure?)',
        );
      await page.waitForTimeout(250);
    }
    const libraries = await this.libraryIds(fileId);
    await this.until(
      `${JSON.stringify(libraries)}.every(globalThis.__pt.hasData)`,
      `the data of the libraries ${libraries.join(', ')}`,
    );
    await this.waitIdle();
  }

  private async libraryIds(fileId: string): Promise<string[]> {
    const res = await fetch(`${this.base}/api/rpc/command/get-file-libraries`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${this.opts.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-client': 'penpot-tools/conformance',
      },
      body: JSON.stringify({ fileId }),
    });
    if (!res.ok) throw new Error(`get-file-libraries ${fileId} → ${res.status}`);
    return ((await res.json()) as Array<{ id: string }>).map((l) => l.id);
  }

  /** Wait until `js` (an expression over the workspace page) is true; throws after the deadline. */
  private async until(js: string, what: string): Promise<void> {
    const deadline = Date.now() + this.timeout;
    while (!(await this.page!.evaluate<boolean>(js))) {
      if (Date.now() > deadline) throw new Error(`oracle: timed out waiting for ${what}`);
      await this.page!.waitForTimeout(100);
    }
  }

  /**
   * Dispatch an event and wait until the editor has called `command` for it
   * and saved. A save the instance refuses throws `EditorSaveRefused`: the
   * editor takes that edit back and never gets to `command`. Null `command`:
   * any answered save will do (2.21 marks a library synced only when all of
   * it is, not after an update-main).
   */
  async emitUntilCalled(build: string, command: string | null): Promise<void> {
    if (!this.page) throw new Error('oracle: no page open');
    let refused: string | undefined;
    const answered = this.page.waitForResponse(
      async (res) => {
        if (!res.ok()) return false;
        if (command && res.url().includes(`/${command}`)) return true;
        if (!/\/update-file(-v2)?(\?|$)/.test(res.url())) return false;
        const body = await res.text();
        const at = body.indexOf('"~:rejected"');
        if (at >= 0) refused = body.slice(at, at + 1500);
        return at >= 0 || command === null;
      },
      { timeout: this.timeout },
    );
    await Promise.all([answered, this.emit(build)]);
    await this.waitIdle();
    if (refused !== undefined) throw new EditorSaveRefused(refused);
  }

  /** Evaluate `js` (an expression or IIFE body using `__pt`) in the workspace page. */
  async eval<T = unknown>(js: string): Promise<T> {
    if (!this.page) throw new Error('oracle: no page open');
    return this.page.evaluate<T>(`(async () => { const P = globalThis.__pt; ${js} })()`);
  }

  /**
   * Save, and wait until the editor has nothing left to lay out, measure, sync
   * or save. `minMs`: time to give first to what the editor may start by itself.
   */
  async waitIdle(minMs = 0): Promise<void> {
    if (!this.page) return;
    await this.page.waitForTimeout(minMs);
    await this.page.evaluate(`globalThis.__pt.saveNow(${this.timeout})`);
  }

  /** Dispatch an editor event built by `build` (JS returning the event) and wait for the save. */
  async emit(build: string): Promise<void> {
    await this.eval(`P.emit(${build}); return null;`);
    await this.waitIdle();
  }

  /** Penpot's own validator over the open file, grouped by error code ({} = valid). */
  async validate(): Promise<Record<string, unknown[]>> {
    return (await this.eval<Record<string, unknown[]> | null>('return P.validate() ?? {};')) ?? {};
  }
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return true; // no location: keep the error
  }
}

export function oracleScreenshotDir(): string {
  return join(process.cwd(), '.oracle');
}
