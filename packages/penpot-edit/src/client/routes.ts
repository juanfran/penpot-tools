/**
 * Which URL a Penpot RPC command is sent to. Penpot serves every command on
 * two routes with the same handler and middleware (backend `rpc.clj`):
 * `/api/rpc/command/<method>` (every version) and `/api/main/methods/<method>`
 * (2.12+). Something in front of Penpot can treat them differently:
 * design.penpot.app's Cloudflare answers a bot challenge (403, an HTML
 * "Just a moment..." page) to `/api/rpc/command/get-profile` only.
 *
 * {@link fetchCommand} sends to the rpc route and, when a proxy refused it
 * with a 403 that is not Penpot's (see {@link isProxyRefusal}), sends the
 * same request once to the methods route and keeps using that route for the
 * method on that instance. A 403 from a proxy never reached Penpot, so the
 * retry cannot apply a write twice.
 *
 * A read (`get-*`) whose connection breaks is sent once more: a connection
 * kept open may have died since (the computer slept, the network changed).
 * A write is not: Penpot may have applied it.
 */

export const RPC_ROUTE = 'api/rpc/command/';
export const METHODS_ROUTE = 'api/main/methods/';

/**
 * A 403 that a proxy or CDN in front of Penpot answered: Cloudflare's
 * `cf-mitigated` header, or an HTML page. Penpot's own errors are JSON or
 * Transit, and its `x-client` check answers 403 with an empty body.
 */
export function isProxyRefusal(res: Pick<Response, 'status' | 'headers'>): boolean {
  if (res.status !== 403) return false;
  if (res.headers.get('cf-mitigated')) return true;
  return /\btext\/html\b/i.test(res.headers.get('content-type') ?? '');
}

/**
 * An error body that is a page, not Penpot's: a non-empty text that is not
 * JSON (the HTML of a CDN challenge or a proxy's error page). Its `<title>`,
 * when it has one.
 */
export function proxyPage(body: unknown): { title?: string } | undefined {
  if (typeof body !== 'string') return undefined;
  const text = body.trim();
  if (!text || text.startsWith('{') || text.startsWith('[')) return undefined;
  if (!/^<|<html|<body|<title/i.test(text)) return undefined;
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
  return title ? { title } : {};
}

/**
 * What to tell an agent about a proxy's 403 page (`title`: the page's
 * `<title>`): it is not a token problem, and what to do.
 */
export function proxyRefusal(title: string | undefined): string {
  return (
    'the answer is not from Penpot but from a proxy or CDN in front of it (an HTML page' +
    `${title ? ` "${title}"` : ''}, such as a Cloudflare bot challenge) that ` +
    'blocked the request before Penpot checked the token, so the token is not the problem. ' +
    'Retry later; if it persists, tell the user the instance blocks API clients on this route.'
  );
}

/** Instance base + method → the methods route, after the rpc route was refused by a proxy. */
const viaMethods = new Set<string>();

/**
 * POST (or whatever `init` says) `method` to the Penpot at `base` (origin
 * plus base path, no trailing slash), on the rpc route unless a proxy
 * refused it there before (see the module doc).
 */
export async function fetchCommand(
  fetchImpl: typeof fetch,
  base: string,
  method: string,
  init: RequestInit,
): Promise<Response> {
  const key = `${base}|${method}`;
  const send = (route: string) => {
    const go = () => fetchImpl(`${base}/${route}${method}`, init);
    return method.startsWith('get-')
      ? go().catch((err: unknown) => {
          // not a timeout nor a cancelled call: that waited long enough
          if (init.signal?.aborted) throw err;
          return go();
        })
      : go();
  };
  if (viaMethods.has(key)) return send(METHODS_ROUTE);
  const res = await send(RPC_ROUTE);
  if (!isProxyRefusal(res)) return res;
  const alt = await send(METHODS_ROUTE);
  // Penpot before 2.12 has no methods route: keep the first (proxy) answer.
  if (alt.status === 404 && !(alt.headers.get('content-type') ?? '').includes('json')) {
    await alt.body?.cancel().catch(() => {});
    return res;
  }
  await res.body?.cancel().catch(() => {});
  if (!isProxyRefusal(alt)) viaMethods.add(key);
  return alt;
}

/** Test hook: forget which methods go through the methods route. */
export function _resetCommandRoutes(): void {
  viaMethods.clear();
}
