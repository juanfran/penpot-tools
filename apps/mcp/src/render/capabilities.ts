/**
 * Quick check that an instance can render for us, cached per base URL (and
 * token): `render.html` is served and loads Penpot's render module, the
 * personal access token is accepted, and headless Chromium starts.
 *
 * It does not draw anything, so it stays fast (~tens of ms once Chromium
 * is up). A real render can still fail later (e.g. an asset the token cannot
 * read); `renderWithPenpot` reports that with a typed error.
 */
import { createHash } from 'node:crypto';
import { renderBrowser } from './browser.ts';
import {
  isPenpotRenderError,
  parsePenpotLocation,
  PenpotRenderError,
  ROOT_ID,
  type PenpotRenderErrorCode,
} from './plan.ts';
import { rpc } from './rpc.ts';

export type PenpotRenderCapability =
  | { ok: true; baseUrl: string; version?: string }
  | { ok: false; baseUrl: string; code: PenpotRenderErrorCode; reason: string };

const OK_TTL_MS = 10 * 60_000;
const FAIL_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 10_000;

const cache = new Map<string, { at: number; result: Promise<PenpotRenderCapability> }>();

/** Penpot version declared by render.html (`globalThis.penpotVersion = "…"`). */
export function parseRenderHtml(html: string): { isRenderPage: boolean; version?: string } {
  const isRenderPage = /render\.js/.test(html) && /\binit\s*\(/.test(html);
  const m = /penpotVersion\s*=\s*"([^"]*)"/.exec(html);
  return { isRenderPage, version: m?.[1] || undefined };
}

async function probe(baseUrl: string, token: string): Promise<PenpotRenderCapability> {
  const fail = (code: PenpotRenderErrorCode, reason: string): PenpotRenderCapability => ({
    ok: false,
    baseUrl,
    code,
    reason,
  });
  let loc;
  try {
    loc = parsePenpotLocation(baseUrl);
  } catch (err) {
    return fail('invalid-input', (err as Error).message);
  }
  if (!token) return fail('invalid-input', 'No Penpot access token.');

  let version: string | undefined;
  try {
    const res = await fetch(loc.renderUrl, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const html = await res.text();
    const parsed = parseRenderHtml(html);
    if (!res.ok || !parsed.isRenderPage) {
      return fail(
        'unavailable',
        `${loc.renderUrl} is not Penpot's render page (HTTP ${res.status}).`,
      );
    }
    version = parsed.version;
  } catch (err) {
    return fail('unavailable', `Could not reach ${loc.renderUrl}: ${(err as Error).message}`);
  }

  try {
    // An unknown token is not a 401 here: Penpot answers the anonymous profile.
    const profile = await rpc<{ id?: string }>(loc, token, 'get-profile', {});
    if (!profile?.id || profile.id === ROOT_ID) {
      return fail(
        'unauthorized',
        'The access token was not accepted (invalid, expired, or access tokens are disabled on this instance).',
      );
    }
  } catch (err) {
    if (isPenpotRenderError(err)) return fail(err.code, err.message);
    return fail('unavailable', (err as Error).message);
  }

  try {
    await renderBrowser.ensureStarted();
  } catch (err) {
    const e = err as PenpotRenderError;
    return fail('browser-unavailable', e.message);
  }
  return { ok: true, baseUrl, version };
}

/**
 * Whether `renderWithPenpot` can be expected to work against `baseUrl` with
 * `token`. Successes are cached 10 min, failures 1 min; concurrent callers
 * share one probe. Never throws.
 */
export function canRenderWithPenpot(
  baseUrl: string,
  token: string,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<PenpotRenderCapability> {
  const base = baseUrl.replace(/\/+$/, '');
  const key = `${base}|${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && !refresh) {
    return hit.result.then((r) => {
      const ttl = r.ok ? OK_TTL_MS : FAIL_TTL_MS;
      if (Date.now() - hit.at < ttl) return r;
      cache.delete(key);
      return canRenderWithPenpot(baseUrl, token);
    });
  }
  const result = probe(base, token).catch(
    (err: unknown): PenpotRenderCapability => ({
      ok: false,
      baseUrl: base,
      code: 'unavailable',
      reason: err instanceof Error ? err.message : String(err),
    }),
  );
  cache.set(key, { at: now, result });
  return result;
}

/** Forget cached probes (all, or one base URL). */
export function clearRenderCapabilityCache(baseUrl?: string): void {
  if (!baseUrl) {
    cache.clear();
    return;
  }
  const base = baseUrl.replace(/\/+$/, '');
  for (const key of cache.keys()) if (key.startsWith(`${base}|`)) cache.delete(key);
}
