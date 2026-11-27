/**
 * Minimal Penpot RPC client for the package scripts (JSON API). Instance,
 * token and project come from the shared conformance configuration
 * (penpot-edit/src/testing/conformance-env.ts); the token is never printed.
 */
import { conformanceEnv } from '../../../penpot-edit/src/testing/conformance-env.ts';

/** Instance root (shared conformance configuration: PENPOT_BASE_URL, default the devenv). */
export const BASE_URL = conformanceEnv().baseUrl;

/** Project for throwaway files (PENPOT_TEST_PROJECT_ID; devenv Drafts by default). */
export const PROJECT_ID = conformanceEnv().projectId;

export function readToken(): string {
  return conformanceEnv().token();
}

export const DEFAULT_FEATURES = [
  'components/v2',
  'styles/v2',
  'layout/grid',
  'fdata/objects-map',
  'fdata/path-data',
  'fdata/shape-data-type',
  'design-tokens/v1',
  'variants/v1',
];

export class RpcError extends Error {
  status: number;
  body: string;
  constructor(method: string, status: number, body: string) {
    super(`${method} → ${status}: ${body.slice(0, 800)}`);
    this.status = status;
    this.body = body;
  }
}

export async function rpc<T>(method: string, body: unknown, token = readToken()): Promise<T> {
  const res = await fetch(`${BASE_URL}/api/rpc/command/${method}`, {
    method: 'POST',
    headers: {
      authorization: `Token ${token}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'x-client': 'penpot-tools/dev',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new RpcError(method, res.status, text);
  return (text ? JSON.parse(text) : null) as T;
}

/**
 * Call `fn(features)`; on `feature-not-supported`/`missing features` errors,
 * read the feature names from the error hint, add them and retry.
 */
export async function withFeatures<T>(
  features: string[],
  fn: (features: string[]) => Promise<T>,
): Promise<{ result: T; features: string[] }> {
  let current = [...features];
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return { result: await fn(current), features: current };
    } catch (err) {
      if (!(err instanceof RpcError)) throw err;
      const names = [...err.body.matchAll(/"([a-z-]+\/[a-z0-9-]+)"/g)].map((m) => m[1]!);
      const extra = names.filter((n) => !current.includes(n));
      if (!/feature/i.test(err.body) || extra.length === 0) throw err;
      current = [...current, ...extra];
    }
  }
  throw new Error('Could not settle file features');
}
