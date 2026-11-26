/**
 * Minimal Penpot RPC client for the package scripts (JSON API). Reads the
 * token from $PENPOT_TOKEN or ~/.config/penpot-tools/state.json and never
 * prints it.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const BASE_URL = (process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450').replace(
  /\/$/,
  '',
);

export function readToken(): string {
  if (process.env['PENPOT_TOKEN']) return process.env['PENPOT_TOKEN'];
  const state = JSON.parse(
    readFileSync(join(homedir(), '.config/penpot-tools/state.json'), 'utf8'),
  ) as { token?: string };
  if (!state.token) throw new Error('No Penpot token (set PENPOT_TOKEN or open the viewer)');
  return state.token;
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
