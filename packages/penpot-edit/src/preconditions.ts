/**
 * Per-shape (and per-entity) preconditions: a stable hash of the attributes
 * a write is about to touch, captured when the plan is made and compared
 * against a fresh replica right before sending (section 6 of the plan).
 */
import { createHash } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import { getChildrenIds } from './apply/util.ts';
import type { Precondition, PreconditionKind, ReplicaFile, Uuid } from './types.ts';

/** `attrs: ['*']` in a precondition = every attribute of the shape/entity. */
export const ALL_ATTRS = '*';

export interface PreconditionFailure extends Precondition {
  reason: string;
  /** Attributes whose value differs (when the target still exists). */
  changedAttrs?: string[];
}

type Rec = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** Canonical form: sorted keys, null ≡ absent, numbers rounded to 1e-6, -0 → 0. */
export function canonical(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    const r = Math.round(value * 1e6) / 1e6;
    return Object.is(r, -0) ? 0 : r;
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    const out: Rec = {};
    for (const k of Object.keys(value as Rec).sort()) {
      const v = canonical((value as Rec)[k]);
      if (v !== null) out[k] = v;
    }
    return out;
  }
  return value;
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')
    .slice(0, 20);
}

function pick(obj: Rec, attrs: readonly string[] | undefined): Rec {
  if (!attrs || attrs.includes(ALL_ATTRS)) return obj;
  const out: Rec = {};
  for (const a of attrs) out[a] = obj[a] ?? null;
  return out;
}

/** Stable hash of `shape` restricted to `attrs` (all attributes when omitted or `['*']`). */
export function hashShape(shape: object, attrs?: readonly string[]): string {
  return digest(pick(shape as Rec, attrs));
}

/** Short printable form of a value, for failure messages. */
export function shortForm(value: unknown, max = 60): string {
  if (value === undefined || value === null) return '∅';
  const s = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(canonical(value));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function snapshotOf(obj: Rec, attrs: readonly string[]): Record<string, unknown> | undefined {
  if (attrs.length === 0 || attrs.includes(ALL_ATTRS)) return undefined;
  return Object.fromEntries(attrs.map((a) => [a, shortForm(obj[a])]));
}

// ---------------------------------------------------------------------------
// Entity lookup
// ---------------------------------------------------------------------------

/**
 * The thing a precondition names, as a plain record, or undefined when it
 * does not exist. Server timestamps (`modifiedAt`) are left out: they move
 * on every save and say nothing about the content.
 */
export function lookupEntity(
  file: ReplicaFile,
  kind: PreconditionKind,
  container: Uuid,
  id: Uuid,
): Rec | undefined {
  const strip = (o: unknown): Rec | undefined => {
    if (!o || typeof o !== 'object') return undefined;
    const { modifiedAt: _m, ...rest } = o as Rec;
    return rest;
  };
  switch (kind) {
    case 'shape':
      return (file.data.pagesIndex[container]?.objects as Rec | undefined)?.[id] as Rec | undefined;
    case 'page': {
      const page = file.data.pagesIndex[id] as unknown as Rec | undefined;
      if (!page) return undefined;
      const { objects: _o, ...rest } = page;
      return rest;
    }
    case 'color':
      return strip((file.data.colors as Rec | undefined)?.[id]);
    case 'typography':
      return strip((file.data.typographies as Rec | undefined)?.[id]);
    case 'component':
      return strip((file.data.components as Rec | undefined)?.[id]);
    case 'token': {
      const set = file.tokens?.sets.find((s) => s.id === container);
      return strip(set?.tokens.find((t) => t.id === id));
    }
    case 'token-set': {
      const set = file.tokens?.sets.find((s) => s.id === id);
      return set ? (strip(set) as Rec) : undefined;
    }
    case 'token-theme': {
      const t = file.tokens?.themes.find((x) => x.id === id);
      return t ? { ...(strip(t) as Rec), sets: [...t.sets].sort() } : undefined;
    }
  }
}

function describeTarget(p: Precondition, file: ReplicaFile, entity?: Rec): string {
  const kind = p.kind ?? 'shape';
  const name =
    (entity?.['name'] as string | undefined) ?? (p.snapshot?.['name'] as string | undefined);
  const label = kind === 'shape' ? 'shape' : kind;
  void file;
  return `${label} ${p.shapeId}${name ? ` (${String(name).replace(/^"|"$/g, '')})` : ''}`;
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/**
 * One precondition per shape: the hash of `attrs` (a list for all shapes, or
 * a function per shape). A shape that does not exist yields `hash: null`
 * ("must still not exist"). `attrs: []` means "must exist".
 */
export function capturePreconditions(
  file: ReplicaFile,
  pageId: Uuid,
  shapeIds: readonly Uuid[],
  attrs: readonly string[] | ((shapeId: Uuid) => readonly string[]),
): Precondition[] {
  return shapeIds.map((shapeId) => {
    const a = [...(typeof attrs === 'function' ? attrs(shapeId) : attrs)];
    return captureEntityPrecondition(file, 'shape', pageId, shapeId, a);
  });
}

/** Same as {@link capturePreconditions} for any {@link PreconditionKind}. */
export function captureEntityPrecondition(
  file: ReplicaFile,
  kind: PreconditionKind,
  container: Uuid,
  id: Uuid,
  attrs: string[] = [ALL_ATTRS],
): Precondition {
  const entity = lookupEntity(file, kind, container, id);
  const p: Precondition = {
    pageId: container,
    shapeId: id,
    attrs,
    hash: entity ? hashShape(entity, attrs.length ? attrs : []) : null,
  };
  if (kind !== 'shape') p.kind = kind;
  const snap = entity ? snapshotOf(entity, attrs) : undefined;
  if (snap) p.snapshot = snap;
  else if (entity && typeof entity['name'] === 'string') p.snapshot = { name: entity['name'] };
  return p;
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

export function checkPreconditions(
  file: ReplicaFile,
  preconditions: readonly Precondition[],
): PreconditionFailure[] {
  const failures: PreconditionFailure[] = [];
  for (const p of preconditions) {
    const f = checkOne(file, p);
    if (f) failures.push(f);
  }
  return failures;
}

function checkOne(file: ReplicaFile, p: Precondition): PreconditionFailure | null {
  const kind = p.kind ?? 'shape';
  const entity = lookupEntity(file, kind, p.pageId, p.shapeId);
  const what = describeTarget(p, file, entity);
  if (p.hash === null) {
    if (!entity) return null;
    return { ...p, reason: `${what} exists now but did not when the plan was made` };
  }
  if (!entity) return { ...p, reason: `${what} was deleted since it was read` };
  if (p.attrs.length === 0) return null;
  if (hashShape(entity, p.attrs) === p.hash) return null;
  if (p.attrs.includes(ALL_ATTRS) || !p.snapshot) {
    return { ...p, reason: `${what} changed since it was read` };
  }
  const changed: string[] = [];
  const details: string[] = [];
  for (const a of p.attrs) {
    const now = shortForm(entity[a]);
    const then = p.snapshot[a];
    if (then !== undefined && now !== then) {
      changed.push(a);
      details.push(`${a}: ${String(then)} → ${now}`);
    }
  }
  if (changed.length === 0) {
    return { ...p, reason: `${what} changed since it was read (${p.attrs.join(', ')})` };
  }
  return {
    ...p,
    changedAttrs: changed,
    reason: `${what} changed since it was read: ${details.join('; ')}`,
  };
}

// ---------------------------------------------------------------------------
// Post-write conditions (for undo)
// ---------------------------------------------------------------------------

interface Target {
  kind: PreconditionKind;
  container: Uuid;
  id: Uuid;
  attrs: Set<string>;
}

/**
 * What every entity `changes` touched looks like in `post` (the file after
 * the write). Undo is safe for an entity only while it still matches.
 * `pre` is the file before the write (to know previous parents).
 */
export function capturePostconditions(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
): Precondition[] {
  const targets = new Map<string, Target>();
  const add = (kind: PreconditionKind, container: Uuid, id: Uuid, attrs: string[]) => {
    const key = `${kind}|${container}|${id}`;
    const t = targets.get(key) ?? { kind, container, id, attrs: new Set<string>() };
    for (const a of attrs) t.attrs.add(a);
    targets.set(key, t);
  };
  // pre-state parents for moves / deletes
  for (const c of changes as unknown as Rec[]) {
    const pageId = c['pageId'] as Uuid | undefined;
    switch (c['type']) {
      case 'add-obj':
        if (pageId) add('shape', pageId, c['id'] as Uuid, [ALL_ATTRS]);
        break;
      case 'mod-obj':
        if (pageId) {
          const ops = (c['operations'] as Rec[])
            .filter((o) => o['type'] === 'set')
            .map((o) => o['attr'] as string);
          add('shape', pageId, c['id'] as Uuid, ops);
        }
        break;
      case 'del-obj':
        if (pageId) {
          const objs = (pre.data.pagesIndex[pageId]?.objects ?? {}) as Rec;
          const target = objs[c['id'] as string] as Rec | undefined;
          add('shape', pageId, c['id'] as Uuid, [ALL_ATTRS]);
          for (const d of getChildrenIds(objs as never, c['id'] as Uuid))
            add('shape', pageId, d, [ALL_ATTRS]);
          const parent = (target?.['parentId'] ?? target?.['frameId']) as Uuid | undefined;
          if (parent) add('shape', pageId, parent, []);
        }
        break;
      case 'mov-objects':
        if (pageId) {
          const objs = (pre.data.pagesIndex[pageId]?.objects ?? {}) as Rec;
          for (const id of c['shapes'] as Uuid[]) {
            add('shape', pageId, id, ['parentId']);
            const pp = (objs[id] as Rec | undefined)?.['parentId'] as Uuid | undefined;
            if (pp) add('shape', pageId, pp, []);
          }
          add('shape', pageId, c['parentId'] as Uuid, []);
        }
        break;
      case 'reorder-children':
        if (pageId) add('shape', pageId, c['parentId'] as Uuid, ['shapes']);
        break;
      case 'reg-objects':
        break;
      case 'add-page':
      case 'del-page':
      case 'mod-page': {
        const id = (c['id'] ?? (c['page'] as Rec | undefined)?.['id']) as Uuid;
        add('page', id, id, c['type'] === 'mod-page' ? ['name', 'background'] : [ALL_ATTRS]);
        break;
      }
      case 'mov-page':
        add('page', c['id'] as Uuid, c['id'] as Uuid, []);
        break;
      case 'add-color':
      case 'mod-color':
      case 'del-color': {
        const id = (c['id'] ?? (c['color'] as Rec)['id']) as Uuid;
        add('color', '' as Uuid, id, [ALL_ATTRS]);
        break;
      }
      case 'add-typography':
      case 'mod-typography':
      case 'del-typography': {
        const id = (c['id'] ?? (c['typography'] as Rec)['id']) as Uuid;
        add('typography', '' as Uuid, id, [ALL_ATTRS]);
        break;
      }
      case 'add-component':
      case 'mod-component':
      case 'del-component':
      case 'restore-component':
        add('component', '' as Uuid, c['id'] as Uuid, [ALL_ATTRS]);
        break;
      case 'set-token':
        add('token', c['setId'] as Uuid, c['tokenId'] as Uuid, [ALL_ATTRS]);
        break;
      case 'set-token-set':
        add('token-set', '' as Uuid, c['id'] as Uuid, [ALL_ATTRS]);
        break;
      case 'set-token-theme':
        add('token-theme', '' as Uuid, c['id'] as Uuid, [ALL_ATTRS]);
        break;
    }
  }
  const out: Precondition[] = [];
  for (const t of targets.values()) {
    const attrs = t.attrs.has(ALL_ATTRS) ? [ALL_ATTRS] : [...t.attrs];
    out.push(captureEntityPrecondition(post, t.kind, t.container, t.id, attrs));
  }
  return out;
}
