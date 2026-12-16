/**
 * The few Penpot RPC reads the renderer needs, done from Node with the
 * personal access token. Errors come back as `PenpotRenderError` so the
 * caller can fall back to the converter preview.
 */
import { fetchCommand, proxyPage, proxyRefusal } from '@penpot-tools/penpot-edit';
import { CLIENT_NAME } from '../client-name.ts';
import {
  errorCodeForStatus,
  PenpotRenderError,
  type PenpotLocation,
  type PlanShape,
} from './plan.ts';

const RPC_TIMEOUT_MS = 15_000;

export async function rpc<T>(
  loc: PenpotLocation,
  token: string,
  method: string,
  body: unknown,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchCommand(fetch, `${loc.origin}${loc.basePath.replace(/\/+$/, '')}`, method, {
      method: 'POST',
      headers: {
        Authorization: `Token ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-client': CLIENT_NAME,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PenpotRenderError(
      'unavailable',
      `Penpot ${method} at ${loc.origin} failed: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const page = res.status === 403 ? proxyPage(text) : undefined;
    if (page) {
      throw new PenpotRenderError(
        'unavailable',
        `Penpot ${method} at ${loc.origin} failed (HTTP 403): ${proxyRefusal(page.title)}`,
      );
    }
    // Penpot's client-header check answers 403 with an empty body, before
    // it looks at the token: not a token problem.
    if (res.status === 403 && !text.trim()) {
      throw new PenpotRenderError(
        'unavailable',
        `Penpot ${method} at ${loc.origin} failed (HTTP 403, empty body): the instance refused the request before checking the token (its \`x-client\` header check). Update penpot-tools, or ask the admin to disable the client-header-check flag.`,
      );
    }
    let code = errorCodeForStatus(res.status);
    // Penpot answers a missing object/page with 400/404 and a typed body.
    if (res.status === 400 && /not-found|object-not-found/.test(text)) code = 'not-found';
    throw new PenpotRenderError(
      code,
      `Penpot ${method} failed (HTTP ${res.status})${code === 'unauthorized' ? ': the access token was rejected (invalid, expired, or access tokens are disabled on this instance)' : ''}.`,
    );
  }
  try {
    return (text ? JSON.parse(text) : null) as T;
  } catch {
    throw new PenpotRenderError('unavailable', `Penpot ${method} returned a non-JSON response.`);
  }
}

export interface PageObjects {
  objects: Record<string, PlanShape>;
}

/** Objects of a page; with `objectId`, only that object and its subtree. */
export function fetchPageObjects(
  loc: PenpotLocation,
  token: string,
  fileId: string,
  pageId: string,
  objectId?: string,
): Promise<PageObjects> {
  return rpc<PageObjects>(loc, token, 'get-page', {
    fileId,
    pageId,
    ...(objectId ? { objectId } : {}),
  });
}

const featuresCache = new Map<string, { at: number; features: string[] }>();
const FEATURES_TTL_MS = 5 * 60_000;

/** Features of the team owning `fileId` (cached 5 min), or undefined if unreadable. */
export async function fetchTeamFeatures(
  loc: PenpotLocation,
  token: string,
  fileId: string,
): Promise<string[] | undefined> {
  const key = `${loc.origin}${loc.basePath}|${fileId}`;
  const hit = featuresCache.get(key);
  if (hit && Date.now() - hit.at < FEATURES_TTL_MS) return hit.features;
  try {
    const team = await rpc<{ features?: string[] }>(loc, token, 'get-team', { fileId });
    const features = Array.isArray(team?.features) ? team.features : [];
    featuresCache.set(key, { at: Date.now(), features });
    return features;
  } catch {
    return undefined;
  }
}
