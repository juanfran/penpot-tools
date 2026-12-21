/**
 * What other sessions changed, per file, attribute by attribute, since a
 * revision: the replica's foreign change log.
 *
 * Every time the replica moves past a revision it did not write itself it
 * records which entities (shapes, pages, colours, typographies, components,
 * tokens, sets, themes, the file's own plugin data) changed, which of their
 * attributes (for plugin data also which keys: `pluginDataAttr`), and what
 * each entity looked like before. Two sources:
 *
 * - a refetch after the revision moved: the old and new replica are compared
 *   (`diffReplicas`);
 * - another session's `lagged` rows replayed during our own write: the
 *   entities each row names are compared before / after it is applied
 *   (`foreignRowTouches`).
 *
 * `executeWrite({ basedOn })` asks it what changed since the revision the
 * caller read, and refuses the parts of a plan that rely on an attribute
 * someone else changed since (`baseConflicts` in `preconditions.ts`). Our
 * own writes are never logged: they are what the caller asked for.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { deepEqual, getChildrenIds, type Objects } from './apply/util.ts';
import { entityKey } from './partition.ts';
import {
  ALL_ATTRS,
  canonical,
  lookupEntity,
  pluginDataEntity,
  pluginDataKeysChanged,
  rootAttr,
  tokenIndex,
  type TokenIndex,
} from './preconditions.ts';
import type { PreconditionKind, ReplicaFile, Uuid } from './types.ts';

type Rec = Record<string, unknown>;

/** One entity another session changed. */
export interface EntityTouch {
  kind: PreconditionKind;
  /** Page id (shapes), token set id (tokens), else empty. */
  container: Uuid;
  id: Uuid;
  /** The entity before the first foreign change (`undefined`: it did not exist). */
  before: Rec | undefined;
  /**
   * Attributes that changed (`*`: created or deleted). A changed `pluginData`
   * also lists each key that changed (`pluginDataAttr`).
   */
  attrs: Set<string>;
}

export interface ForeignEntry {
  /** The entry covers revisions `(fromRevn, revn]`. */
  fromRevn: number;
  revn: number;
  touches: Map<string, EntityTouch>;
}

export type ChangesSince =
  | { ok: true; touches: Map<string, EntityTouch>; revns: [number, number] | null }
  | { ok: false; reason: string };

/** Foreign entries kept per file; older bases are refused as unverifiable. */
export const MAX_FOREIGN_ENTRIES = 200;
/**
 * Entities logged per file, all entries together (each keeps the entity as
 * it was): past it the oldest entries go, as past `MAX_FOREIGN_ENTRIES`.
 */
export const MAX_FOREIGN_TOUCHES = 20_000;

const keyOf = (kind: PreconditionKind, container: Uuid, id: Uuid) =>
  entityKey({ kind, pageId: container, shapeId: id });

/** Same stored value for `attr`, in the canonical form preconditions hash. */
export function sameAttr(a: Rec | undefined, b: Rec | undefined, attr: string): boolean {
  const x = a?.[attr];
  const y = b?.[attr];
  if (x === y || deepEqual(x, y)) return true;
  return JSON.stringify(canonical(x, attr)) === JSON.stringify(canonical(y, attr));
}

/** Attributes whose canonical value differs between two versions of an entity. */
export function changedAttrs(a: Rec, b: Rec): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (!sameAttr(a, b, k)) out.push(k);
  return out;
}

function touch(
  out: Map<string, EntityTouch>,
  kind: PreconditionKind,
  container: Uuid,
  id: Uuid,
  before: Rec | undefined,
  after: Rec | undefined,
): void {
  if (!before && !after) return;
  const attrs = !before || !after ? [ALL_ATTRS] : changedAttrs(before, after);
  if (!attrs.length) return;
  if (attrs.includes('pluginData'))
    attrs.push(...pluginDataKeysChanged(before?.['pluginData'], after?.['pluginData']));
  const key = keyOf(kind, container, id);
  const t = out.get(key);
  if (t) for (const a of attrs) t.attrs.add(a);
  else out.set(key, { kind, container, id, before, attrs: new Set(attrs) });
}

type Ref = { kind: PreconditionKind; container: Uuid; id: Uuid };

/** Every entity of `file` that a precondition can name. */
function allRefs(file: ReplicaFile): Ref[] {
  const refs: Ref[] = [];
  const none = '' as Uuid;
  for (const pid of file.data.pages) {
    refs.push({ kind: 'page', container: pid, id: pid });
    const guides = (file.data.pagesIndex[pid] as unknown as Rec | undefined)?.['guides'];
    for (const id of Object.keys((guides as Rec | undefined) ?? {}))
      refs.push({ kind: 'guide', container: pid, id: id as Uuid });
    for (const id of Object.keys(file.data.pagesIndex[pid]?.objects ?? {}))
      refs.push({ kind: 'shape', container: pid, id: id as Uuid });
  }
  refs.push({ kind: 'file', container: none, id: file.id });
  const data = file.data as unknown as Rec;
  for (const [kind, field] of [
    ['color', 'colors'],
    ['typography', 'typographies'],
    ['component', 'components'],
  ] as const)
    for (const id of Object.keys((data[field] as Rec | undefined) ?? {}))
      refs.push({ kind, container: none, id: id as Uuid });
  refs.push(...tokenRefs(file));
  return refs;
}

function tokenRefs(file: ReplicaFile): Ref[] {
  const refs: Ref[] = [];
  for (const s of file.tokens?.sets ?? []) {
    refs.push({ kind: 'token-set', container: s.id, id: s.id });
    for (const t of s.tokens) refs.push({ kind: 'token', container: s.id, id: t.id });
  }
  for (const t of file.tokens?.themes ?? [])
    refs.push({ kind: 'token-theme', container: '' as Uuid, id: t.id });
  return refs;
}

/**
 * Entity-level difference between two versions of a file (a replica and a
 * fresh fetch of a later revision). Unchanged entities cost one `deepEqual`
 * per attribute; only differences are compared canonically.
 */
export function diffReplicas(prev: ReplicaFile, next: ReplicaFile): Map<string, EntityTouch> {
  const out = new Map<string, EntityTouch>();
  const seen = new Set<string>();
  const prevIdx = tokenIndex(prev);
  const nextIdx = tokenIndex(next);
  for (const file of [prev, next]) {
    for (const r of allRefs(file)) {
      const key = keyOf(r.kind, r.container, r.id);
      if (seen.has(key)) continue;
      seen.add(key);
      touch(
        out,
        r.kind,
        r.container,
        r.id,
        lookupEntity(prev, r.kind, r.container, r.id, prevIdx),
        lookupEntity(next, r.kind, r.container, r.id, nextIdx),
      );
    }
  }
  return out;
}

/**
 * The entities one change may alter, read on the file before it applies
 * (`null`: a change we cannot attribute; the caller refetches to know).
 * Changes that no precondition can name (media, base font size,
 * `reg-objects`) name nothing; the tokens source and status are attributes
 * of the file entity.
 */
function candidates(file: ReplicaFile, change: Change): Ref[] | null {
  const c = change as unknown as Rec;
  const none = '' as Uuid;
  const pageId = c['pageId'] as Uuid | undefined;
  const objects = (pageId ? file.data.pagesIndex[pageId]?.objects : undefined) as
    | Objects
    | undefined;
  const shape = (id: unknown): Ref[] =>
    pageId && typeof id === 'string' ? [{ kind: 'shape', container: pageId, id: id as Uuid }] : [];
  const parentOf = (id: unknown) =>
    (objects?.[id as Uuid] as unknown as Rec | undefined)?.['parentId'];
  switch (change.type) {
    case 'add-obj':
      return [...shape(c['id']), ...shape(c['parentId'] ?? c['frameId'])];
    case 'mod-obj':
    case 'fix-obj':
      return shape(c['id']);
    case 'del-obj':
      return [
        ...shape(c['id']),
        ...shape(parentOf(c['id'])),
        ...(objects ? getChildrenIds(objects, c['id'] as Uuid).flatMap(shape) : []),
      ];
    case 'mov-objects':
      return [
        ...shape(c['parentId']),
        ...(c['shapes'] as unknown[]).flatMap((id) => [...shape(id), ...shape(parentOf(id))]),
      ];
    case 'reorder-children':
      return shape(c['parentId']);
    case 'reg-objects':
      return [];
    case 'add-page':
    case 'mod-page':
    case 'del-page':
    case 'mov-page': {
      const id = (c['id'] ?? (c['page'] as Rec | undefined)?.['id']) as Uuid | undefined;
      // a moved page shifts the others' indexes: no precondition reads them
      return id ? [{ kind: 'page', container: id, id }] : null;
    }
    case 'set-guide':
      return pageId ? [{ kind: 'guide', container: pageId, id: c['id'] as Uuid }] : null;
    case 'set-flow':
    case 'set-default-grid':
      return pageId ? [{ kind: 'page', container: pageId, id: pageId }] : null;
    case 'add-color':
    case 'mod-color':
    case 'del-color': {
      const id = (c['id'] ?? (c['color'] as Rec | undefined)?.['id']) as Uuid;
      return [{ kind: 'color', container: none, id }];
    }
    case 'add-typography':
    case 'mod-typography':
    case 'del-typography': {
      const id = (c['id'] ?? (c['typography'] as Rec | undefined)?.['id']) as Uuid;
      return [{ kind: 'typography', container: none, id }];
    }
    case 'add-component':
    case 'mod-component':
    case 'del-component':
    case 'restore-component':
    case 'purge-component':
      return [{ kind: 'component', container: none, id: c['id'] as Uuid }];
    case 'set-plugin-data': {
      const ref = pluginDataEntity(c, file);
      return ref ? [{ kind: ref.kind, container: ref.container, id: ref.id }] : [];
    }
    case 'set-token':
      return [
        { kind: 'token', container: c['setId'] as Uuid, id: c['tokenId'] as Uuid },
        { kind: 'token-set', container: c['setId'] as Uuid, id: c['setId'] as Uuid },
      ];
    case 'set-token-set':
    case 'set-token-theme':
    case 'rename-token-set-group':
    case 'move-token-set':
    case 'move-token-set-group':
      // sets and themes refer to each other by name: compare them all (few)
      return tokenRefs(file).filter((r) => r.kind !== 'token');
    case 'set-tokens-status':
    case 'set-own-tokens-status':
    case 'set-tokens-source':
      // file attributes (`lookupEntity` 'file'): where the tokens come from, what is active
      return [{ kind: 'file', container: none, id: file.id }];
    case 'set-base-font-size':
    case 'add-media':
    case 'mod-media':
    case 'del-media':
      return [];
    default:
      return null;
  }
}

/**
 * Apply another session's row to `file` (in place) and return what it
 * changed, entity by entity. `complete: false` when a change could not be
 * attributed: the row is applied all the same, and the caller has the
 * refetch log the rest. A row that fails partway (`error`) is left half
 * applied: what it changed up to there is still in `touches`.
 */
export function applyForeignRow(
  file: ReplicaFile,
  changes: readonly Change[],
): {
  touches: Map<string, EntityTouch>;
  complete: boolean;
  report?: ReturnType<typeof applyChanges>;
  error?: unknown;
} {
  const refs = new Map<string, Ref>();
  let complete = true;
  for (const c of changes) {
    const list = candidates(file, c);
    if (!list) {
      complete = false;
      continue;
    }
    for (const r of list) refs.set(keyOf(r.kind, r.container, r.id), r);
  }
  const before = new Map<string, Rec | undefined>();
  let idx: TokenIndex | undefined = refs.size > 8 ? tokenIndex(file) : undefined;
  for (const [k, r] of refs) {
    const e = lookupEntity(file, r.kind, r.container, r.id, idx);
    before.set(k, e ? structuredClone(e) : undefined);
  }
  let report: ReturnType<typeof applyChanges> | undefined;
  let error: unknown;
  try {
    report = applyChanges(file, changes as Change[]);
  } catch (err) {
    error = err;
  }
  const touches = new Map<string, EntityTouch>();
  idx = refs.size > 8 ? tokenIndex(file) : undefined;
  for (const [k, r] of refs)
    touch(
      touches,
      r.kind,
      r.container,
      r.id,
      before.get(k),
      lookupEntity(file, r.kind, r.container, r.id, idx),
    );
  return error === undefined
    ? { touches, complete, ...(report ? { report } : {}) }
    : { touches, complete: false, error };
}

/**
 * What our own changes set, entity by entity (`*`: the whole entity): after
 * our write those values are ours, whatever others had set before
 * (`ForeignLog.supersede`). Change types not listed set nothing here.
 */
export function ownWrites(changes: readonly Change[], fileId: Uuid): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const none = '' as Uuid;
  const add = (kind: PreconditionKind, container: Uuid, id: unknown, attrs: string[]) => {
    if (typeof id !== 'string' || !attrs.length) return;
    const key = keyOf(kind, container, id as Uuid);
    const set = out.get(key) ?? new Set<string>();
    for (const a of attrs) set.add(a);
    out.set(key, set);
  };
  for (const change of changes) {
    const c = change as unknown as Rec;
    const pageId = c['pageId'] as Uuid;
    switch (change.type) {
      case 'mod-obj': {
        const ops = (c['operations'] as Rec[] | undefined) ?? [];
        const attrs = ops.flatMap((o) =>
          o['type'] === 'set'
            ? [String(o['attr'])]
            : o['type'] === 'set-touched'
              ? ['touched']
              : o['type'] === 'set-remote-synced'
                ? ['remoteSynced']
                : [],
        );
        add('shape', pageId, c['id'], attrs);
        break;
      }
      case 'add-obj':
      case 'del-obj':
        add('shape', pageId, c['id'], [ALL_ATTRS]);
        break;
      case 'mov-objects':
        for (const id of (c['shapes'] as unknown[] | undefined) ?? [])
          add('shape', pageId, id, ['parentId', 'frameId']);
        break;
      case 'add-color':
      case 'mod-color':
      case 'del-color':
        add('color', none, c['id'] ?? (c['color'] as Rec | undefined)?.['id'], [ALL_ATTRS]);
        break;
      case 'add-typography':
      case 'mod-typography':
      case 'del-typography':
        add('typography', none, c['id'] ?? (c['typography'] as Rec | undefined)?.['id'], [
          ALL_ATTRS,
        ]);
        break;
      case 'add-component':
      case 'mod-component':
      case 'del-component':
        add('component', none, c['id'], [ALL_ATTRS]);
        break;
      case 'set-token':
        add('token', c['setId'] as Uuid, c['tokenId'], [ALL_ATTRS]);
        break;
      case 'set-guide':
        add('guide', pageId, c['id'], [ALL_ATTRS]);
        break;
      case 'set-plugin-data': {
        const ref = pluginDataEntity(c, { id: fileId });
        if (ref) add(ref.kind, ref.container, ref.id, [ref.attr]);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** The foreign change log of one file. */
export class ForeignLog {
  private entries: ForeignEntry[] = [];
  /** Touches in all entries (bounded by `MAX_FOREIGN_TOUCHES`). */
  private size = 0;

  /** Bases at or after this revision can be checked. */
  constructor(public coveredFrom: number) {}

  add(entry: ForeignEntry): void {
    if (!entry.touches.size) return;
    this.entries.push(entry);
    this.size += entry.touches.size;
    while (this.entries.length > MAX_FOREIGN_ENTRIES || this.size > MAX_FOREIGN_TOUCHES) {
      const dropped = this.entries.shift()!;
      this.size -= dropped.touches.size;
      this.coveredFrom = dropped.revn;
    }
  }

  /** Forget everything before `revn` (a change we could not attribute, a restore). */
  reset(revn: number): void {
    this.entries = [];
    this.size = 0;
    this.coveredFrom = revn;
  }

  /**
   * Our own write set these attributes (`ownWrites`): what others had set
   * there before is overwritten, so it no longer conflicts with what the
   * caller writes next (they chose to write over it, e.g. with an explicit
   * `basedOn` past that change).
   */
  supersede(own: ReadonlyMap<string, ReadonlySet<string>>): void {
    if (!own.size) return;
    for (const e of this.entries) {
      for (const [key, attrs] of own) {
        const t = e.touches.get(key);
        if (!t) continue;
        if (!attrs.has(ALL_ATTRS)) for (const a of attrs) t.attrs.delete(a);
        // plugin data: the map counts as changed by others while one of its keys does
        if (
          t.attrs.has('pluginData') &&
          ![...t.attrs].some((a) => a !== 'pluginData' && rootAttr(a) === 'pluginData')
        )
          t.attrs.delete('pluginData');
        if (attrs.has(ALL_ATTRS) || !t.attrs.size) {
          e.touches.delete(key);
          this.size--;
        }
      }
    }
  }

  /**
   * Every entity other sessions changed after `revn`, with its state before
   * the first such change. An entry that straddles `revn` (one refetch
   * across it) counts whole.
   */
  since(revn: number, current: number): ChangesSince {
    if (revn > current)
      return {
        ok: false,
        reason: `basedOn ${revn} is ahead of the file (revn ${current})`,
      };
    if (revn < this.coveredFrom)
      return {
        ok: false,
        reason: `this server cannot tell what changed between revn ${revn} and ${this.coveredFrom}`,
      };
    const touches = new Map<string, EntityTouch>();
    let first: number | undefined;
    let last: number | undefined;
    for (const e of this.entries) {
      if (e.revn <= revn) continue;
      first ??= Math.max(e.fromRevn, revn) + 1;
      last = e.revn;
      for (const [k, t] of e.touches) {
        const prev = touches.get(k);
        if (prev) for (const a of t.attrs) prev.attrs.add(a);
        else touches.set(k, { ...t, attrs: new Set(t.attrs) });
      }
    }
    return { ok: true, touches, revns: first !== undefined ? [first, last!] : null };
  }
}
