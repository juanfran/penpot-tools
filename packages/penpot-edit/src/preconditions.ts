/**
 * Per-shape (and per-entity) preconditions: a stable hash of the attributes
 * a write is about to touch, captured when the plan is made and compared
 * against a fresh replica right before sending (section 6 of the plan).
 */
import { createHash } from 'node:crypto';
import { parseSvgPath, toCamel, type Change } from '@penpot-tools/penpot-model';
import { getChildrenIds } from './apply/util.ts';
import type { EntityTouch } from './changelog.ts';
import { entityKey } from './partition.ts';
import type {
  Precondition,
  PreconditionKind,
  ReplicaFile,
  TokenModel,
  TokenSetModel,
  TokenThemeModel,
  Uuid,
} from './types.ts';
import type { Objects } from './apply/util.ts';
import { derivedAttrs, flowItemOf } from './undo-derived.ts';
import type { ShapeRecord } from './apply/util.ts';
import { displayNamespace } from './plugin-data.ts';

/** `attrs: ['*']` in a precondition = every attribute of the shape/entity. */
export const ALL_ATTRS = '*';

// ---------------------------------------------------------------------------
// Attribute paths: one plugin data key
// ---------------------------------------------------------------------------

const PLUGIN_DATA = 'pluginData';
const PLUGIN_DATA_PATH = `${PLUGIN_DATA}:`;

/**
 * The precondition attribute for one plugin data key (`namespace` as stored,
 * e.g. `shared/my-plugin`): plugin data merges key by key (a
 * `set-plugin-data` sets one key), so a write relies on the keys it sets,
 * not on the whole map; another writer's other keys are not a conflict.
 */
/** What a ruler guide holds (Penpot `schema:guide`, its id aside): what a `guide` precondition hashes. */
export const GUIDE_ATTRS = ['axis', 'position', 'frameId', 'color'] as const;

export function pluginDataAttr(namespace: string, key: string): string {
  return PLUGIN_DATA_PATH + JSON.stringify([namespace, key]);
}

/** `[namespace, key]` of a {@link pluginDataAttr}, else undefined. */
function pluginDataPath(attr: string): [string, string] | undefined {
  if (!attr.startsWith(PLUGIN_DATA_PATH)) return undefined;
  try {
    const v = JSON.parse(attr.slice(PLUGIN_DATA_PATH.length)) as unknown;
    return Array.isArray(v) && v.length === 2 ? [String(v[0]), String(v[1])] : undefined;
  } catch {
    return undefined;
  }
}

/** The top-level attribute an attribute (or attribute path) lives in. */
export function rootAttr(attr: string): string {
  return attr.startsWith(PLUGIN_DATA_PATH) ? PLUGIN_DATA : attr;
}

/** The value of `attr` (an attribute or a {@link pluginDataAttr}) on `obj`. */
export function attrValue(obj: Record<string, unknown> | undefined, attr: string): unknown {
  const path = pluginDataPath(attr);
  if (!path) return obj?.[attr];
  const data = obj?.[PLUGIN_DATA] as
    | Record<string, Record<string, unknown> | undefined>
    | undefined;
  return data?.[path[0]]?.[path[1]];
}

/**
 * The {@link pluginDataAttr}s whose value differs between two plugin data
 * maps (an entity's `pluginData` before and after a change).
 */
export function pluginDataKeysChanged(a: unknown, b: unknown): string[] {
  type PD = Record<string, Record<string, unknown> | undefined>;
  const x = (a ?? {}) as PD;
  const y = (b ?? {}) as PD;
  const out: string[] = [];
  for (const ns of new Set([...Object.keys(x), ...Object.keys(y)]))
    for (const k of new Set([...Object.keys(x[ns] ?? {}), ...Object.keys(y[ns] ?? {})]))
      if ((x[ns]?.[k] ?? null) !== (y[ns]?.[k] ?? null)) out.push(pluginDataAttr(ns, k));
  return out;
}

export interface PreconditionFailure extends Precondition {
  reason: string;
  /** Attributes whose value differs (when the target still exists). */
  changedAttrs?: string[];
  /** Set when the change happened after the caller's read (`basedOn`), not only after planning. */
  since?: number;
}

type Rec = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** Display form for messages: sorted keys, null dropped, numbers rounded; values as stored. */
function plain(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? round(value) : String(value);
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === 'object') {
    const out: Rec = {};
    for (const k of Object.keys(value as Rec).sort()) {
      const v = plain((value as Rec)[k]);
      if (v !== null) out[k] = v;
    }
    return out;
  }
  return value;
}

const round = (n: number): number => {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

/** Keys whose `false` means the same as absent (Penpot writes either). */
const FALSE_IS_ABSENT = new Set(['flipX', 'flipY', 'hidden', 'blocked', 'hideInViewer']);
/** Set-valued attributes (order carries no meaning). */
const SET_VALUED = new Set(['touched']);

/**
 * Path / bool `content` in one form: the backend stores float32 segments and
 * sends them as `M20.0,200.0…`; our writes may hold `M20,200 …` or
 * `[{command, params}]`. Segments as `[cmd, …float32 params]`. Strings we
 * cannot parse (arcs, garbage) are kept as they are.
 */
function canonicalPath(value: unknown): unknown[] | undefined {
  let segs: Array<{ command?: string; params?: Record<string, unknown> }> | undefined;
  if (typeof value === 'string') segs = parseSvgPath(value);
  else if (Array.isArray(value) && value.every((x) => x && typeof x === 'object' && 'command' in x))
    segs = value as typeof segs;
  if (!segs) return undefined;
  const f = (v: unknown) => (typeof v === 'number' ? round(Math.fround(v)) : null);
  return segs.map((sg) => {
    const p = sg.params ?? {};
    switch (sg.command) {
      case 'move-to':
        return ['M', f(p['x']), f(p['y'])];
      case 'line-to':
        return ['L', f(p['x']), f(p['y'])];
      case 'curve-to':
        return ['C', f(p['c1x']), f(p['c1y']), f(p['c2x']), f(p['c2y']), f(p['x']), f(p['y'])];
      case 'close-path':
        return ['Z'];
      default:
        return [String(sg.command)];
    }
  });
}

/**
 * Canonical form, so that a replica updated by our own writes hashes like a
 * fresh `get-file` of the same state: sorted keys; null ≡ absent ≡ empty
 * list/map; numbers rounded to 1e-6 (-0 → 0); path `content` as float32
 * segments whatever its form; hex colours lower-case; `false` ≡ absent for
 * flags Penpot writes either way; set-valued attributes sorted.
 */
export function canonical(value: unknown, key?: string): unknown {
  if (value === null || value === undefined) return null;
  if (key !== undefined && FALSE_IS_ABSENT.has(key) && value === false) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? round(value) : String(value);
  if (typeof value === 'string') {
    if (key === 'content') return canonicalPath(value) ?? value;
    if (key !== undefined && /color$/i.test(key) && /^#[0-9a-f]{3,8}$/i.test(value))
      return value.toLowerCase();
    return value;
  }
  if (Array.isArray(value)) {
    if (key === 'content') {
      const p = canonicalPath(value);
      if (p !== undefined) return p.length ? p : null;
    }
    if (value.length === 0) return null;
    const items = value.map((x) => canonical(x));
    if (key !== undefined && SET_VALUED.has(key)) return items.map((x) => JSON.stringify(x)).sort();
    return items;
  }
  if (typeof value === 'object') {
    const out: Rec = {};
    for (const k of Object.keys(value as Rec).sort()) {
      const v = canonical((value as Rec)[k], k);
      if (v !== null) out[k] = v;
    }
    return Object.keys(out).length ? out : null;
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
  for (const a of attrs) out[a] = attrValue(obj, a) ?? null;
  return out;
}

/** Stable hash of `shape` restricted to `attrs` (all attributes when omitted or `['*']`). */
export function hashShape(shape: object, attrs?: readonly string[]): string {
  return digest(pick(shape as Rec, attrs));
}

/** Short printable form of a value, for failure messages. */
export function shortForm(value: unknown, max = 60): string {
  if (value === undefined || value === null) return '∅';
  const s = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(plain(value));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const num = (n: unknown) => (typeof n === 'number' ? String(Math.round(n * 100) / 100) : '?');

/** Plain text of a text `content` (paragraphs joined with ⏎). */
function contentText(content: unknown): string {
  const paras: string[] = [];
  const walk = (n: unknown, into: string[] | null) => {
    if (!n || typeof n !== 'object') return;
    const r = n as Rec;
    if (r['type'] === 'paragraph') {
      const line: string[] = [];
      for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c, line);
      paras.push(line.join(''));
      return;
    }
    if (typeof r['text'] === 'string' && into) into.push(r['text']);
    for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c, into);
  };
  walk(content, null);
  return paras.join('⏎');
}

/**
 * Printable form of one attribute, as the reader thinks of it: a text's
 * words (plus a digest, so a style-only change still shows), fills as
 * colours, a selrect as size and position.
 */
function attrForm(attr: string, value: unknown): string {
  if (value === undefined || value === null) return '∅';
  if (attr === 'content' && typeof value === 'object' && !Array.isArray(value)) {
    const t = contentText(value);
    if (t || (value as Rec)['type'] === 'root')
      return `${shortForm(t, 50)} #${digest(value).slice(0, 8)}`;
  }
  if ((attr === 'fills' || attr === 'strokes') && Array.isArray(value)) {
    if (value.length === 0) return 'none';
    const key = attr === 'fills' ? 'fill' : 'stroke';
    return value
      .map((f) => {
        const r = (f ?? {}) as Rec;
        const c =
          (r[`${key}Color`] as string | undefined) ??
          (r[`${key}ColorGradient`] ? 'gradient' : r[`${key}Image`] ? 'image' : '?');
        const o = r[`${key}Opacity`];
        return typeof o === 'number' && o < 1 ? `${c} ${Math.round(o * 100)}%` : c;
      })
      .join(', ');
  }
  if (attr === 'selrect' && typeof value === 'object') {
    const r = value as Rec;
    return `${num(r['width'])}×${num(r['height'])} at (${num(r['x'])}, ${num(r['y'])})`;
  }
  if (attr === 'positionData' && Array.isArray(value))
    return `${value.length} line box(es) #${digest(value).slice(0, 8)}`;
  return shortForm(value);
}

function snapshotOf(obj: Rec, attrs: readonly string[]): Record<string, unknown> | undefined {
  if (attrs.length === 0 || attrs.includes(ALL_ATTRS)) return undefined;
  return Object.fromEntries(attrs.map((a) => [a, attrForm(a, attrValue(obj, a))]));
}

const GEOMETRY_PRIMARY = ['x', 'y', 'width', 'height', 'selrect'];
/** Attributes that only restate others (shown only when nothing they derive from changed). */
const DERIVED: Record<string, readonly string[]> = {
  points: GEOMETRY_PRIMARY,
  transform: ['rotation'],
  transformInverse: ['rotation', 'transform'],
  selrect: ['x', 'y', 'width', 'height'],
  positionData: ['content', ...GEOMETRY_PRIMARY],
};
/** What the reader calls an attribute in a conflict message. */
const ATTR_LABEL: Record<string, string> = {
  content: 'text',
  positionData: 'text layout',
};
/** Order of the details: what the content is first, then where it is. */
const ATTR_RANK = ['content', 'name', 'fills', 'strokes', 'hidden', 'opacity'];

/** What the reader calls an attribute (or attribute path) in a conflict message. */
function attrLabel(attr: string): string {
  const path = pluginDataPath(attr);
  if (path) return `plugin data ${displayNamespace(path[0])}.${path[1]}`;
  return ATTR_LABEL[attr] ?? attr;
}

/** `old → new` for one changed attribute. */
function changeDetail(attr: string, then: string, now: string): string {
  const label = attrLabel(attr);
  if (attr === 'content') {
    const words = (f: string) => f.replace(/ #[0-9a-f]{8}$/, '');
    if (words(then) === words(now)) return `${label}: style changed (same words ${words(now)})`;
    return `${label}: ${words(then)} → ${words(now)}`;
  }
  if (attr === 'positionData') return `${label} changed`;
  return `${label}: ${then} → ${now}`;
}

// ---------------------------------------------------------------------------
// Entity lookup
// ---------------------------------------------------------------------------

/** Token sets, tokens and themes by id, for many lookups on one file. */
export interface TokenIndex {
  sets: Map<Uuid, TokenSetModel>;
  /** `${setId}|${tokenId}` */
  tokens: Map<string, TokenModel>;
  themes: Map<Uuid, TokenThemeModel>;
}

export function tokenIndex(file: ReplicaFile): TokenIndex {
  const idx: TokenIndex = { sets: new Map(), tokens: new Map(), themes: new Map() };
  for (const s of file.tokens?.sets ?? []) {
    idx.sets.set(s.id, s);
    for (const t of s.tokens) idx.tokens.set(`${s.id}|${t.id}`, t);
  }
  for (const t of file.tokens?.themes ?? []) idx.themes.set(t.id, t);
  return idx;
}

/**
 * The thing a precondition names, as a plain record, or undefined when it
 * does not exist. Server timestamps (`modifiedAt`) are left out: they move
 * on every save and say nothing about the content. `index`: a
 * {@link tokenIndex} of `file`, for token lookups in a loop.
 */
export function lookupEntity(
  file: ReplicaFile,
  kind: PreconditionKind,
  container: Uuid,
  id: Uuid,
  index?: TokenIndex,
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
    case 'guide': {
      const guides = (file.data.pagesIndex[container] as unknown as Rec | undefined)?.['guides'];
      const g = (guides as Rec | undefined)?.[id];
      return g && typeof g === 'object' ? { ...(g as Rec) } : undefined;
    }
    case 'color':
      return strip((file.data.colors as Rec | undefined)?.[id]);
    case 'typography':
      return strip((file.data.typographies as Rec | undefined)?.[id]);
    case 'component':
      return strip((file.data.components as Rec | undefined)?.[id]);
    case 'token': {
      if (index) return strip(index.tokens.get(`${container}|${id}`));
      const set = file.tokens?.sets.find((s) => s.id === container);
      return strip(set?.tokens.find((t) => t.id === id));
    }
    case 'token-set': {
      const set = index ? index.sets.get(id) : file.tokens?.sets.find((s) => s.id === id);
      return set ? (strip(set) as Rec) : undefined;
    }
    case 'token-theme': {
      const t = index ? index.themes.get(id) : file.tokens?.themes.find((x) => x.id === id);
      return t ? { ...(strip(t) as Rec), sets: [...t.sets].sort() } : undefined;
    }
    case 'file': {
      // the file's own attributes a write can set: its plugin data, and
      // where its tokens come from and which themes / sets are active
      // (id lists sorted: their order means nothing)
      const data = file.data as unknown as Rec;
      const out: Rec = {};
      if (data[PLUGIN_DATA] !== undefined) out[PLUGIN_DATA] = data[PLUGIN_DATA];
      if (data['tokensSource'] !== undefined) out['tokensSource'] = data['tokensSource'];
      for (const k of ['tokensStatus', 'ownTokensStatus']) {
        const st = data[k] as { activeThemeIds?: string[]; activeSetIds?: string[] } | undefined;
        if (st)
          out[k] = {
            activeThemeIds: [...(st.activeThemeIds ?? [])].sort(),
            activeSetIds: [...(st.activeSetIds ?? [])].sort(),
          };
      }
      return out;
    }
  }
}

/** `shape <id> (Name)`, `token <id> (name)`…: how messages name an entity. */
export function describeTarget(p: Precondition, file: ReplicaFile, entity?: Rec): string {
  const kind = p.kind ?? 'shape';
  const name =
    (entity?.['name'] as string | undefined) ?? (p.snapshot?.['name'] as string | undefined);
  if (kind === 'file') return `the file${file.name ? ` "${file.name}"` : ''}`;
  if (kind === 'guide') {
    const frameId = entity?.['frameId'];
    const objects = file.data.pagesIndex[p.pageId]?.objects as Rec | undefined;
    const board = typeof frameId === 'string' ? (objects?.[frameId] as Rec | undefined) : undefined;
    return `guide ${p.shapeId}${board ? ` on board "${String(board['name'])}"` : ''}`;
  }
  const label = kind === 'shape' ? 'shape' : kind;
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
  index?: TokenIndex,
): Precondition {
  const entity = lookupEntity(file, kind, container, id, index);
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
  const index = indexFor(file, preconditions);
  for (const p of preconditions) {
    const f = checkOne(file, p, index);
    if (f) failures.push(f);
  }
  return failures;
}

/** A token index when `preconditions` name more than a few tokens / sets / themes. */
export function indexFor(
  file: ReplicaFile,
  preconditions: readonly { kind?: PreconditionKind }[],
): TokenIndex | undefined {
  let n = 0;
  for (const p of preconditions)
    if (p.kind?.startsWith('token') && ++n > 4) return tokenIndex(file);
  return undefined;
}

function checkOne(
  file: ReplicaFile,
  p: Precondition,
  index?: TokenIndex,
): PreconditionFailure | null {
  const kind = p.kind ?? 'shape';
  const entity = lookupEntity(file, kind, p.pageId, p.shapeId, index);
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
  const forms = new Map<string, [string, string]>();
  for (const a of p.attrs) {
    const then = p.snapshot[a];
    if (then === undefined) continue;
    const now = attrForm(a, attrValue(entity, a));
    if (now !== then) {
      changed.push(a);
      forms.set(a, [String(then), now]);
    }
  }
  if (changed.length === 0) {
    return { ...p, reason: `${what} changed since it was read (${p.attrs.join(', ')})` };
  }
  const shown = changed
    .filter((a) => !(DERIVED[a] ?? []).some((d) => changed.includes(d)))
    .sort((a, b) => rank(a) - rank(b));
  const details = shown.map((a) => changeDetail(a, ...forms.get(a)!));
  return {
    ...p,
    changedAttrs: changed,
    reason: `${what} changed since it was read: ${[...new Set(details)].join('; ')}`,
  };
}

function rank(attr: string): number {
  const i = ATTR_RANK.indexOf(attr);
  return i < 0 ? ATTR_RANK.length : i;
}

// ---------------------------------------------------------------------------
// Since the caller's read (basedOn)
// ---------------------------------------------------------------------------

const POSITION_ATTRS = ['x', 'y', 'selrect', 'points'];

/**
 * A board's or group's children list: others' changes to it (a layer added,
 * removed, moved) merge with ours (`add-obj` / `mov-objects` insert, they do
 * not overwrite), so it is not checked since the caller's read; the plan's
 * own check still covers it from planning to send. Except on a layer the
 * plan deletes (`removed`): deleting it takes whatever others put in it.
 */
const MERGED_ATTRS = new Set(['shapes']);

/**
 * Whether a precondition is checked against changes since the caller's read
 * (`basedOn`): not one the plan creates, nor one on existence only (a
 * deletion fails the plan's own check), nor one on a children list only,
 * unless the plan deletes that layer (`removed`: `removedBy`).
 */
export function checkedSinceRead(p: Precondition, removed?: ReadonlySet<string>): boolean {
  if (p.hash === null || p.attrs.length === 0) return false;
  return removed?.has(entityKey(p)) || p.attrs.some((a) => !MERGED_ATTRS.has(a));
}

/**
 * Children of `cur` that `before` did not have (added or moved in) and that someone else put
 * there from outside what the plan deletes. Ours only when our own writes
 * created or moved them there (`ours`: `ReplicaStore.placedByUs`), never
 * because nothing says otherwise; a move by others from inside the deleted
 * subtree is not lost to anyone.
 */
function addedByOthers(
  before: Rec,
  cur: Rec,
  pageId: Uuid,
  touches: ReadonlyMap<string, EntityTouch>,
  removed: ReadonlySet<string>,
  ours?: ReadonlySet<string>,
): string[] {
  const had = new Set((before['shapes'] as string[] | undefined) ?? []);
  return ((cur['shapes'] as string[] | undefined) ?? []).filter((id) => {
    if (had.has(id)) return false;
    const key = entityKey({ kind: 'shape', pageId, shapeId: id as Uuid });
    if (ours?.has(key)) return false;
    const from = touches.get(key)?.before?.['parentId'] as Uuid | undefined;
    return !(from && removed.has(entityKey({ kind: 'shape', pageId, shapeId: from })));
  });
}

/**
 * Entity keys of the layers `changes` delete: each `del-obj` and everything
 * under it in `file` (deleting a board deletes its children).
 */
export function removedBy(file: ReplicaFile, changes: readonly Change[]): Set<string> {
  const out = new Set<string>();
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] !== 'del-obj') continue;
    const pageId = c['pageId'] as Uuid;
    const id = c['id'] as Uuid;
    out.add(entityKey({ kind: 'shape', pageId, shapeId: id }));
    const objs = file.data.pagesIndex[pageId]?.objects as Objects | undefined;
    if (objs?.[id])
      for (const d of getChildrenIds(objs, id))
        out.add(entityKey({ kind: 'shape', pageId, shapeId: d }));
  }
  return out;
}

/**
 * What the layout recomputed on `cur` since `before`: `derivedAttrs` for a
 * flow child; for a layer inside a grouped flow item, its position only if
 * it moved exactly as that group did (same delta, same size).
 */
function layoutDerived(
  objects: Objects,
  cur: ShapeRecord,
  before: Rec,
  pageId: Uuid,
  touches: ReadonlyMap<string, EntityTouch>,
): Set<string> {
  const out = derivedAttrs(objects, cur, { groupChildren: false });
  const item = flowItemOf(objects, cur);
  if (!item || item === cur) return out;
  const box = (r: Rec | undefined) => (r?.['selrect'] ?? {}) as Record<string, number | undefined>;
  const itemBefore = touches.get(entityKey({ kind: 'shape', pageId, shapeId: item.id }))?.before;
  const [i1, i0, s1, s0] = [box(item), box(itemBefore ?? item), box(cur), box(before)];
  const same = (a: number | undefined, b: number | undefined) =>
    Math.abs((a ?? 0) - (b ?? 0)) < 0.01;
  const withGroup =
    same((s1['x'] ?? 0) - (s0['x'] ?? 0), (i1['x'] ?? 0) - (i0['x'] ?? 0)) &&
    same((s1['y'] ?? 0) - (s0['y'] ?? 0), (i1['y'] ?? 0) - (i0['y'] ?? 0)) &&
    same(s1['width'], s0['width']) &&
    same(s1['height'], s0['height']);
  if (withGroup) for (const a of POSITION_ATTRS) out.add(a);
  return out;
}

/**
 * The preconditions of a plan that rely on something another session changed
 * after `baseRevn` (the revision the caller read), given what changed since
 * (`ReplicaStore.changesSince`). Attribute level: a precondition fails only
 * when an attribute it covers was changed by someone else and differs now
 * from what it was at the read (changed and changed back is no conflict);
 * `*` covers every attribute; `[]` only the entity's existence. Entities
 * created since the read are not conflicts (the caller could not rely on
 * them), nor are shapes the plan creates (`hash: null`). Attributes the
 * layout or the content recomputes (a flow child's position, a hugging or
 * filling size, a text's line layout: `derivedAttrs`) are not someone's
 * edit of that layer: a sibling resized in a flex board moves it. A layer
 * inside a group that is the flow item counts as moved by the layout only
 * when it moved exactly with that group (a nudge inside the group is an
 * edit).
 */
export function baseConflicts(
  now: ReplicaFile,
  preconditions: readonly Precondition[],
  touches: ReadonlyMap<string, EntityTouch>,
  baseRevn: number,
  removed?: ReadonlySet<string>,
  ours?: ReadonlySet<string>,
): PreconditionFailure[] {
  const out: PreconditionFailure[] = [];
  const seen = new Set<string>();
  const index = indexFor(now, preconditions);
  for (const p of preconditions) {
    if (p.hash === null) continue;
    const kind = p.kind ?? 'shape';
    const key = entityKey(p);
    const t = touches.get(key);
    if (!t?.before || seen.has(key)) continue;
    const before = t.before;
    const cur = lookupEntity(now, kind, p.pageId, p.shapeId, index);
    const what = describeTarget(p, now, cur ?? before);
    const by = `since your read at revn ${baseRevn}`;
    if (!cur) {
      seen.add(key);
      out.push({ ...p, since: baseRevn, reason: `${what} was deleted by someone else ${by}` });
      continue;
    }
    if (p.attrs.length === 0) continue;
    const all = p.attrs.includes(ALL_ATTRS);
    const covered = (
      all ? [...new Set([...Object.keys(before), ...Object.keys(cur)])] : p.attrs
    ).filter((a) => !MERGED_ATTRS.has(a) || removed?.has(key));
    const objects =
      kind === 'shape'
        ? (now.data.pagesIndex[p.pageId]?.objects as Objects | undefined)
        : undefined;
    const derived = objects
      ? layoutDerived(objects, cur as ShapeRecord, before, p.pageId, touches)
      : undefined;
    // a layer the plan deletes: only layers others put in it since count
    // (one they removed or reordered is not lost by the delete)
    const added =
      kind === 'shape' && removed?.has(key)
        ? addedByOthers(before, cur, p.pageId, touches, removed, ours)
        : ([] as string[]);
    const changed = covered.filter(
      (a) =>
        (t.attrs.has(ALL_ATTRS) || t.attrs.has(a)) &&
        !derived?.has(a) &&
        (a === 'shapes'
          ? added.length > 0
          : JSON.stringify(canonical(attrValue(before, a), a)) !==
            JSON.stringify(canonical(attrValue(cur, a), a))),
    );
    if (!changed.length) continue;
    seen.add(key);
    const shown = changed
      .filter((a) => a !== 'shapes' && !(DERIVED[a] ?? []).some((d) => changed.includes(d)))
      .sort((a, b) => rank(a) - rank(b));
    const name = (id: string) => (objects?.[id as Uuid] as Rec | undefined)?.['name'];
    const details = [
      ...(added.length
        ? [
            `${added.length} layer${added.length === 1 ? '' : 's'} added by someone else, deleted with it: ${added
              .slice(0, 3)
              .map((id) => (typeof name(id) === 'string' ? `"${name(id) as string}"` : id))
              .join(', ')}${added.length > 3 ? ` +${added.length - 3} more` : ''}`,
          ]
        : []),
      ...new Set(
        shown.map((a) =>
          changeDetail(a, attrForm(a, attrValue(before, a)), attrForm(a, attrValue(cur, a))),
        ),
      ),
    ];
    out.push({
      ...p,
      since: baseRevn,
      changedAttrs: changed,
      reason: `${what} was changed by someone else ${by}: ${details.slice(0, 6).join('; ')}${details.length > 6 ? `; +${details.length - 6} more` : ''}`,
    });
  }
  return out;
}

/**
 * The entity a `set-plugin-data` change writes and the attribute path of
 * its key, as preconditions name them (undefined: an object type we do not
 * know).
 */
export function pluginDataEntity(
  c: Rec,
  file: Pick<ReplicaFile, 'id'>,
): { kind: PreconditionKind; container: Uuid; id: Uuid; attr: string } | undefined {
  const oid = c['objectId'] as Uuid;
  const attr = pluginDataAttr(String(c['namespace']), String(c['key']));
  const none = '' as Uuid;
  switch (c['objectType']) {
    case 'shape':
      return c['pageId']
        ? { kind: 'shape', container: c['pageId'] as Uuid, id: oid, attr }
        : undefined;
    case 'page':
      return { kind: 'page', container: oid, id: oid, attr };
    case 'file':
      return { kind: 'file', container: none, id: file.id, attr };
    case 'color':
    case 'typography':
    case 'component':
      return { kind: c['objectType'], container: none, id: oid, attr };
    default:
      return undefined;
  }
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
          const ops = (c['operations'] as Rec[]).flatMap((o) =>
            o['type'] === 'set'
              ? [toCamel(o['attr'] as string)]
              : o['type'] === 'assign'
                ? Object.keys(o['value'] as Rec).map(toCamel)
                : o['type'] === 'set-touched'
                  ? ['touched']
                  : [],
          );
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
        // a new page's layers as the write left them: undoing it (deleting the
        // page) must not take a layer someone changed since
        if (c['type'] === 'add-page')
          for (const oid of Object.keys(post.data.pagesIndex[id]?.objects ?? {}))
            add('shape', id, oid as Uuid, [ALL_ATTRS]);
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
      case 'set-guide':
        // guide by guide: another guide changed since does not block this one
        add('guide', pageId!, c['id'] as Uuid, [...GUIDE_ATTRS]);
        break;
      case 'set-flow':
      case 'set-default-grid':
        add('page', pageId!, pageId!, [c['type'] === 'set-flow' ? 'flows' : 'defaultGrids']);
        break;
      case 'set-plugin-data': {
        const ref = pluginDataEntity(c, post);
        if (ref) add(ref.kind, ref.container, ref.id, [ref.attr]);
        break;
      }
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
  const index = indexFor(post, [...targets.values()]);
  for (const t of targets.values()) {
    const attrs = t.attrs.has(ALL_ATTRS) ? [ALL_ATTRS] : [...t.attrs];
    out.push(captureEntityPrecondition(post, t.kind, t.container, t.id, attrs, index));
  }
  return out;
}
