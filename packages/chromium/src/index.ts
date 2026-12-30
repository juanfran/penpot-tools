/**
 * One headless Chromium per set of launch flags, shared by every user in the
 * process (html-to-penpot measurement, penpot-text, the MCP renders).
 *
 * - Lazy: nothing starts until a user asks for the browser.
 * - Users never share a BrowserContext: each opens its own (own routing,
 *   JS setting, viewport, storage, HTTP cache), so sharing the browser does
 *   not weaken what a context isolates.
 * - Launch flags are browser wide (`--font-render-hinting=none` changes
 *   every glyph advance), so users asking for different flags get different
 *   browsers.
 * - Idle close: the browser closes once no user has held it for
 *   `idleCloseMs` (default 5 min); the next use launches it again. Users that
 *   keep contexts or pages around drop them in `onClose`.
 */
import { chromium, type Browser } from 'playwright';
import { gpuLauncher, type Launch } from './gpu.ts';
import { awaitChromium, installChromium } from './install.ts';

export type { Browser } from 'playwright';
export { installChromium } from './install.ts';

/** Close a browser after this long without any user holding it. */
export const DEFAULT_IDLE_CLOSE_MS = 5 * 60_000;

/** Starts Chromium with these flags (headless). Injectable for tests. */
export type ChromiumLauncher = (args: string[], gpu: boolean) => Promise<Browser>;

let autoInstall = false;

const launchPlain: Launch = async (args) => {
  try {
    return await chromium.launch({ headless: true, args });
  } catch (err) {
    if (!autoInstall || !/Executable doesn't exist/.test(String(err))) throw err;
    await awaitChromium();
    return chromium.launch({ headless: true, args });
  }
};
const launchOnGpu = gpuLauncher(launchPlain);
const defaultLauncher: ChromiumLauncher = (args, gpu) => (gpu ? launchOnGpu : launchPlain)(args);

export interface SharedChromiumOptions {
  /** Who uses it (diagnostics only). */
  name: string;
  /** Chromium command-line flags. Different flags, different browser. */
  args?: readonly string[];
  /** Draw on the machine's GPU if it has one that works (`gpu.ts`). */
  gpu?: boolean;
}

/** One running (or launchable) browser for one set of flags. */
class Host {
  private browser: Promise<Browser> | null = null;
  private active = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  readonly users = new Set<SharedChromium>();

  constructor(
    readonly args: readonly string[],
    private gpu: boolean,
    private readonly pool: ChromiumPool,
  ) {}

  get running(): boolean {
    return this.browser !== null;
  }

  launch(): Promise<Browser> {
    if (!this.browser) {
      const launching = this.pool.launcher([...this.args], this.gpu).then((b) => {
        b.on('disconnected', () => {
          if (this.browser !== launching) return;
          // It crashed; a driver may be why, so the next one draws on the CPU.
          this.gpu = false;
          this.dropped();
        });
        return b;
      });
      this.browser = launching;
      this.pool.hookExit();
      launching.then(
        () => this.scheduleIdle(),
        () => {
          if (this.browser === launching) this.browser = null;
        },
      );
    }
    return this.browser;
  }

  retain(): void {
    this.active++;
    this.clearIdle();
  }

  release(n = 1): void {
    if (n <= 0) return;
    this.active = Math.max(0, this.active - n);
    this.scheduleIdle();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private scheduleIdle(): void {
    if (this.active > 0 || !this.browser) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.active === 0) void this.close();
    }, this.pool.idleCloseMs);
    this.idleTimer.unref();
  }

  /** The browser went away (closed, crashed): forget it and tell the users. */
  private dropped(): void {
    this.browser = null;
    this.clearIdle();
    for (const user of this.users) user.notifyClosed();
  }

  async close(): Promise<void> {
    const p = this.browser;
    if (!p) return;
    this.dropped();
    await p.then((b) => b.close()).catch(() => undefined);
  }

  async closeIfIdle(): Promise<void> {
    if (this.active === 0) await this.close();
  }
}

/**
 * A user's handle on the browser for its flags. Hold it (`use`, or
 * `retain`/`release`) while working: a held browser is never idle-closed.
 */
export class SharedChromium {
  private held = 0;
  private readonly listeners = new Set<() => void>();

  /** @internal */
  constructor(
    private readonly host: Host,
    readonly name: string,
  ) {
    host.users.add(this);
  }

  get args(): readonly string[] {
    return this.host.args;
  }

  /** Whether the browser is running or launching. */
  get running(): boolean {
    return this.host.running;
  }

  /** The browser, launched if needed. Hold it while you use it. */
  browser(): Promise<Browser> {
    return this.host.launch();
  }

  retain(): void {
    this.held++;
    this.host.retain();
  }

  /** Undo one `retain`; extra calls are ignored. */
  release(): void {
    if (this.held === 0) return;
    this.held--;
    this.host.release();
  }

  /** Run `fn` with the browser held. */
  async use<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
    this.retain();
    try {
      return await fn(await this.host.launch());
    } finally {
      this.release();
    }
  }

  /**
   * `cb` runs when the browser closes (idle, crash, `close`): contexts and
   * pages opened on it are gone. Returns an unsubscribe function.
   */
  onClose(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** @internal */
  notifyClosed(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        /* a listener only drops references */
      }
    }
  }

  /**
   * This user is done for now (tests, CLIs, shutdown): drop its holds and
   * close the browser unless another user holds it. Using it again
   * relaunches it.
   */
  async close(): Promise<void> {
    this.host.release(this.held);
    this.held = 0;
    await this.host.closeIfIdle();
  }
}

/** The browsers of a process, one per set of flags. */
export class ChromiumPool {
  private readonly hosts = new Map<string, Host>();
  private exitHooked = false;

  constructor(
    readonly launcher: ChromiumLauncher = defaultLauncher,
    public idleCloseMs = DEFAULT_IDLE_CLOSE_MS,
  ) {}

  user({ name, args = [], gpu = false }: SharedChromiumOptions): SharedChromium {
    const key = JSON.stringify([gpu, ...[...args].sort()]);
    let host = this.hosts.get(key);
    if (!host) {
      host = new Host([...args], gpu, this);
      this.hosts.set(key, host);
    }
    return new SharedChromium(host, name);
  }

  /** @internal Close the browsers when the process runs out of work. */
  hookExit(): void {
    if (this.exitHooked || this !== defaultPool) return;
    this.exitHooked = true;
    process.once('beforeExit', () => void this.closeAll());
  }

  /** How many browsers are running or launching. */
  get running(): number {
    return [...this.hosts.values()].filter((h) => h.running).length;
  }

  /** Close every browser now, held or not (shutdown). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.hosts.values()].map((h) => h.close()));
  }
}

const defaultPool = new ChromiumPool();

/** A handle on the process-wide browser for `args`. */
export function sharedChromium(options: SharedChromiumOptions): SharedChromium {
  return defaultPool.user(options);
}

/**
 * From now on Chromium is downloaded when it is missing: right away, in the
 * background, and by a launch that finds it gone.
 */
export function autoInstallChromium(): void {
  autoInstall = true;
  // a launch that needs it tries again, and reports what fails
  installChromium().catch(() => undefined);
}

/** Close every shared browser of the process (shutdown). */
export function closeAllChromium(): Promise<void> {
  return defaultPool.closeAll();
}
