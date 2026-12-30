/**
 * Node's `fetch` closes an idle connection after 4 s unless the server says
 * how long it keeps it, and Penpot's nginx keeps them 65 s without saying so.
 * An agent thinks for longer than 4 s between calls, so nearly every call
 * opened a connection again (DNS, TCP, TLS: ~200 ms to a remote Penpot).
 */

/** Below what nginx (65 s) and the usual load balancers (60 s) keep. */
const IDLE_MS = 50_000;

/**
 * Keep the connections of `fetch` open `idleMs` while idle. Node has no
 * public setting for it without the `undici` package: the agent it keeps on
 * `globalThis` is replaced by one of its own class. A Node that keeps it
 * elsewhere just goes on as it is (returns false).
 */
export function keepConnections(idleMs = IDLE_MS): boolean {
  idle = idleMs;
  usedAt = Date.now();
  return newConnections();
}

let idle: number | undefined;
let usedAt = 0;

/**
 * Before a tool call: when more than the idle time went by on the wall clock,
 * leave the kept connections alone and open new ones. Node's timers stand
 * still while the computer sleeps, so it still counts on connections the
 * other side dropped long ago (a request on one waits until its timeout).
 */
export function dropOldConnections(now = Date.now()): void {
  if (idle === undefined) return;
  const old = now - usedAt > idle;
  usedAt = now;
  if (old) newConnections();
}

function newConnections(): boolean {
  void new Headers(); // Node makes the agent when it loads its fetch, on first use
  let set = false;
  for (const version of [1, 2]) {
    const key = Symbol.for(`undici.globalDispatcher.${version}`);
    const current = (globalThis as Record<symbol, unknown>)[key];
    const Agent = current?.constructor as (new (o: object) => unknown) | undefined;
    // `Agent`, or `EnvHttpProxyAgent` under NODE_USE_ENV_PROXY; not a wrapper around one
    if (!Agent || !/Agent$/.test(Agent.name)) continue;
    try {
      (globalThis as Record<symbol, unknown>)[key] = new Agent({ keepAliveTimeout: idle });
      set = true;
    } catch {
      /* keep Node's own */
    }
  }
  return set;
}
