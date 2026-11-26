/**
 * Minimal raw RPC helper for the applier conformance suite. Deliberately
 * independent of `client/` (written in parallel): plain `fetch`, JSON in,
 * Transit or JSON out. The token is read from `PENPOT_TOKEN` or the viewer's
 * `~/.config/penpot-tools/state.json`; it is never logged.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  JSON_COMPAT,
  kw,
  parse,
  stringify,
  toKebab,
  uuid as tuuid,
} from '@penpot-tools/penpot-model';
import type { Change } from '@penpot-tools/penpot-model';
import { tokensLibFromTransit } from '../client/tokens.ts';
import type { FileData, ReplicaFile, Uuid } from '../types.ts';

export const BASE = (process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450').replace(/\/+$/, '');
export const TEST_PROJECT = (process.env['PENPOT_TEST_PROJECT'] ??
  '08e7d139-a774-812a-8009-01b8a3e029e3') as Uuid;

function token(): string {
  const env = process.env['PENPOT_TOKEN'];
  if (env) return env;
  const state = JSON.parse(
    readFileSync(join(homedir(), '.config', 'penpot-tools', 'state.json'), 'utf8'),
  ) as {
    token?: string;
  };
  if (!state.token) throw new Error('no Penpot token (PENPOT_TOKEN or state.json)');
  return state.token;
}

export async function rpc<T = Record<string, unknown>>(
  method: string,
  body: unknown,
  opts: { transit?: boolean } = {},
): Promise<T> {
  const res = await fetch(`${BASE}/api/rpc/command/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${token()}`,
      'Content-Type': 'application/json',
      Accept: opts.transit ? 'application/transit+json' : 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${res.status}: ${text.slice(0, 1500)}`);
  if (!text) return {} as T;
  return (opts.transit ? parse(text, JSON_COMPAT) : JSON.parse(text)) as T;
}

/**
 * Features we declare. Not declaring the storage features
 * (`fdata/objects-map`, `fdata/pointer-map`) makes the backend send plain
 * objects instead of lazily-encoded blobs, as the JSON API does.
 */
function clientFeatures(fileFeatures: string[]): string[] {
  return fileFeatures.filter((f) => f !== 'fdata/objects-map' && f !== 'fdata/pointer-map');
}

export async function createFile(name: string): Promise<{ id: Uuid; features: string[] }> {
  const f = await rpc<{ id: Uuid; features: string[] }>('create-file', {
    name,
    projectId: TEST_PROJECT,
  });
  return { id: f.id, features: clientFeatures(f.features) };
}

export async function deleteFile(id: Uuid): Promise<void> {
  await rpc('delete-file', { id });
}

/** The raw Transit text of get-file (to see real keyword names). */
export async function readRawTransit(id: Uuid, features: string[]): Promise<string> {
  const res = await fetch(`${BASE}/api/rpc/command/get-file`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/transit+json',
    },
    body: JSON.stringify({ id, features }),
  });
  return res.text();
}

export async function readFile(id: Uuid, features: string[]): Promise<ReplicaFile> {
  const raw = await rpc<Record<string, unknown>>('get-file', { id, features }, { transit: true });
  const data = raw['data'] as Record<string, unknown>;
  const tokens = tokensLibFromTransit(data['tokensLib']);
  delete data['tokensLib'];
  return {
    id,
    name: String(raw['name']),
    revn: Number(raw['revn']),
    vern: Number(raw['vern'] ?? 0),
    features,
    data: data as unknown as FileData,
    tokens,
  };
}

/**
 * JSON wire form of a change. The JSON API kebab-cases map *keys* but not
 * values, and `mod-obj`'s `attr` is a value: sent as `appliedTokens` it
 * would create a bogus `:appliedTokens` attribute next to
 * `:applied-tokens`. So attrs go out kebab-case.
 */
export function toJsonWire(c: Change): Change {
  if (c.type !== 'mod-obj') return c;
  return {
    ...c,
    operations: c.operations.map((op) =>
      op.type === 'set' ? { ...op, attr: toKebab(op.attr) } : op,
    ),
  };
}

export async function updateFile(
  file: { id: Uuid; revn: number; vern: number; features: string[] },
  changes: Change[],
): Promise<{ revn: number; lagged: unknown[]; rejected?: unknown }> {
  changes = changes.map(toJsonWire);
  return rpc('update-file', {
    id: file.id,
    revn: file.revn,
    vern: file.vern,
    sessionId: randomUUID(),
    features: file.features,
    changes,
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Transit form of the few change types that cannot travel as JSON: Penpot
 * declares `shapes` / `after-shape` of `mov-objects` and `reorder-children`
 * as `::sm/any`, so over JSON they stay strings and never match the uuid
 * keys of `objects` (both changes silently do nothing). Only those two types
 * are supported here.
 */
function toTransitChange(c: Change): unknown {
  if (c.type !== 'mov-objects' && c.type !== 'reorder-children') {
    throw new Error(`toTransitChange: ${c.type} not supported`);
  }
  const conv = (v: unknown): unknown =>
    typeof v === 'string' && UUID.test(v) ? tuuid(v) : Array.isArray(v) ? v.map(conv) : v;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) {
    if (v === undefined) continue;
    out[k] = k === 'type' ? kw(v as string) : conv(v);
  }
  return out;
}

export async function updateFileTransit(
  file: { id: Uuid; revn: number; vern: number; features: string[] },
  changes: Change[],
): Promise<{ revn: number; lagged: unknown[]; rejected?: unknown }> {
  const body = stringify({
    id: tuuid(file.id),
    revn: file.revn,
    vern: file.vern,
    sessionId: tuuid(randomUUID()),
    features: new Set(file.features),
    changes: changes.map(toTransitChange),
  });
  const res = await fetch(`${BASE}/api/rpc/command/update-file`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${token()}`,
      'Content-Type': 'application/transit+json',
      Accept: 'application/json',
    },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`update-file (transit) ${res.status}: ${text.slice(0, 1500)}`);
  return JSON.parse(text) as { revn: number; lagged: unknown[]; rejected?: unknown };
}

/** JSON for everything except mov-objects / reorder-children, which need Transit (see above). */
export async function sendChanges(
  file: { id: Uuid; revn: number; vern: number; features: string[] },
  changes: Change[],
): Promise<Array<{ revn: number; lagged: unknown[]; rejected?: unknown }>> {
  const out: Array<{ revn: number; lagged: unknown[]; rejected?: unknown }> = [];
  let rev = file.revn;
  let batch: Change[] = [];
  let mode: 'json' | 'transit' | null = null;
  const flush = async () => {
    if (!batch.length) return;
    const r =
      mode === 'transit'
        ? await updateFileTransit({ ...file, revn: rev }, batch)
        : await updateFile({ ...file, revn: rev }, batch);
    out.push(r);
    rev = Math.max(rev + 1, ...((r.lagged ?? []) as Array<{ revn: number }>).map((l) => l.revn));
    batch = [];
  };
  for (const c of changes) {
    const m = c.type === 'mov-objects' || c.type === 'reorder-children' ? 'transit' : 'json';
    if (mode !== m) await flush();
    mode = m;
    batch.push(c);
  }
  await flush();
  return out;
}
