/**
 * "Twin" comparison for the component conformance suite: the same case is
 * built twice in one file, once by our planners and once by the Penpot
 * editor (the oracle), then the two results are compared attribute by
 * attribute after mapping our ids to Penpot's.
 *
 * Normalisations (not semantic differences): ids are mapped; numbers
 * compare with 1e-3 tolerance (the editor's float32 noise); `touched` is a
 * set and `[]` ≡ absent; `flipX`/`flipY` false ≡ absent; text
 * `positionData` is skipped (the editor lays texts out itself; it is owned
 * by penpot-text).
 */
import type { ReplicaFile, Uuid } from '../../types.ts';
import type { Objects, Rec, ShapeRecord } from '../model.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SKIP = new Set(['id', 'modifiedAt', 'positionData']);

export class IdMap {
  readonly map = new Map<string, string>();
  set(ours: string, theirs: string): void {
    this.map.set(ours, theirs);
  }
  get(ours: string): string | undefined {
    return this.map.get(ours);
  }
  /** Pair two subtrees by position (children in `shapes` order). */
  pairTrees(
    ours: Objects,
    ourRoot: Uuid,
    theirs: Objects,
    theirRoot: Uuid,
    out: string[] = [],
  ): string[] {
    this.set(ourRoot, theirRoot);
    const a = (ours[ourRoot]?.['shapes'] as Uuid[] | undefined) ?? [];
    const b = (theirs[theirRoot]?.['shapes'] as Uuid[] | undefined) ?? [];
    if (a.length !== b.length) {
      out.push(`${String(ours[ourRoot]?.name)}: ${a.length} children ≠ ${b.length} in Penpot`);
    }
    for (let i = 0; i < Math.min(a.length, b.length); i++)
      this.pairTrees(ours, a[i]!, theirs, b[i]!, out);
    return out;
  }
}

function mapValue(v: unknown, ids: IdMap): unknown {
  if (typeof v === 'string') {
    if (UUID.test(v)) return ids.get(v) ?? v;
    if (v.startsWith('swap-slot-') && UUID.test(v.slice(10)))
      return `swap-slot-${ids.get(v.slice(10)) ?? v.slice(10)}`;
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => mapValue(x, ids));
  if (v && typeof v === 'object') {
    const out: Rec = {};
    for (const [k, x] of Object.entries(v as Rec))
      out[UUID.test(k) ? (ids.get(k) ?? k) : k] = mapValue(x, ids);
    return out;
  }
  return v;
}

function norm(key: string, v: unknown): unknown {
  if (v === undefined) return null;
  if ((key === 'flipX' || key === 'flipY') && v === false) return null;
  if (key === 'touched') {
    const list = Array.isArray(v) ? [...(v as string[])].sort() : [];
    return list.length ? list : null;
  }
  return v;
}

export function diffValues(a: unknown, b: unknown, path: string, out: string[], key = ''): void {
  a = norm(key, a);
  b = norm(key, b);
  if (a === b) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > 1e-3) out.push(`${path}: ${a} ≠ ${b}`);
    return;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    out.push(`${path}: ${short(a)} ≠ ${short(b)}`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      out.push(`${path}: ${short(a)} ≠ ${short(b)}`);
      return;
    }
    a.forEach((x, i) => diffValues(x, (b as unknown[])[i], `${path}[${i}]`, out));
    return;
  }
  const ao = a as Rec;
  const bo = b as Rec;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (SKIP.has(k)) continue;
    diffValues(ao[k], bo[k], `${path}.${k}`, out, k);
  }
}

function short(v: unknown): string {
  const s = JSON.stringify(v);
  return s && s.length > 140 ? `${s.slice(0, 139)}…` : String(s);
}

/** Differences between our subtree and Penpot's, both already paired in `ids`. */
export function compareTrees(
  ours: Objects,
  ourRoot: Uuid,
  theirs: Objects,
  theirRoot: Uuid,
  ids: IdMap,
  opts: { ignore?: string[] } = {},
): string[] {
  const out = ids.pairTrees(ours, ourRoot, theirs, theirRoot);
  const ignore = new Set(opts.ignore ?? []);
  const walk = (id: Uuid) => {
    const s = ours[id] as ShapeRecord | undefined;
    const t = theirs[ids.get(id) as Uuid] as ShapeRecord | undefined;
    if (!s || !t) return;
    const label = String(s.name);
    const keys = new Set([...Object.keys(s), ...Object.keys(t)]);
    for (const k of keys) {
      if (SKIP.has(k) || ignore.has(k)) continue;
      if (k === 'positionData') continue;
      diffValues(mapValue(s[k], ids), t[k], `${label}.${k}`, out, k);
    }
    for (const c of (s['shapes'] as Uuid[] | undefined) ?? []) walk(c);
  };
  walk(ourRoot);
  return out;
}

/** Compare our component record with Penpot's (ids mapped). */
export function compareComponents(
  ours: ReplicaFile,
  ourId: Uuid,
  theirs: ReplicaFile,
  theirId: Uuid,
  ids: IdMap,
): string[] {
  const a = ((ours.data as unknown as Rec)['components'] as Rec)[ourId] as Rec | undefined;
  const b = ((theirs.data as unknown as Rec)['components'] as Rec)[theirId] as Rec | undefined;
  if (!a || !b) return [`component ${a ? theirId : ourId} missing`];
  const out: string[] = [];
  const pick = (c: Rec) => {
    const { objects, modifiedAt: _m, id: _i, ...rest } = c;
    return { ...rest, objectCount: objects ? Object.keys(objects as Rec).length : null };
  };
  diffValues(mapValue(pick(a), ids), pick(b), `component ${String(a['name'])}`, out);
  return out;
}
