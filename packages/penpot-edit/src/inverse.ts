/**
 * Undo lists. `invertChanges(file, changes)` returns the changes that, applied
 * after `changes`, bring `file` back to where it was. It walks the list on a
 * scratch copy so every change is inverted against the state the previous
 * ones left, and returns the inverses in reverse order.
 *
 * A few things Penpot gives no change type for cannot be restored exactly
 * (e.g. the position of a deleted token theme in its group, or the legacy
 * `activeThemes` list). Those are reported by `invertChangesWithReport` in
 * `inexact`; `executeWrite` surfaces them as warnings.
 */
import { shareFile } from './clone-file.ts';
import type {
  AddObjChange,
  Change,
  DelObjChange,
  ModObjChange,
  MovObjectsChange,
  ObjOperation,
  RegObjectsChange,
  ReorderChildrenChange,
  SetTokenChange,
  SetTokenSetChange,
  SetTokenThemeChange,
} from '@penpot-tools/penpot-model';
import { parsePathContent } from '@penpot-tools/penpot-geom';
import { toCamel } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { pluginDataTarget, type AddComponentWire } from './apply/library.ts';
import { setMaskSelrect, updateBoolShape, updateGroupSelrect } from './apply/geometry.ts';
import { containerObjects, movObjectsInvalidReason, type ContainerRef } from './apply/shapes.ts';
import { closeAttrs } from './apply/touched.ts';
import {
  getOwnTokensStatus,
  getTokensStatus,
  normalizeSetName,
  setsInGroup,
  setTreeLevels,
  themePath,
  type MoveTokenSetChange,
} from './apply/tokens.ts';
import {
  deepEqual,
  getChildrenIds,
  getParentIds,
  inComponentCopy,
  indexToLandAt,
  ROOT_ID,
  type Objects,
  type ShapeRecord,
} from './apply/util.ts';
import type { ReplicaFile, TokenSetModel, TokensLibModel, TokenThemeModel, Uuid } from './types.ts';

export interface InverseReport {
  inverse: Change[];
  /** Human-readable notes about state the inverse cannot restore exactly. */
  inexact: string[];
}

type Rec = Record<string, unknown>;
export type Finish = (post: ReplicaFile) => Change[];

const asChange = (c: unknown) => c as Change;
const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

export function invertChanges(file: ReplicaFile, changes: readonly Change[]): Change[] {
  return invertChangesWithReport(file, changes).inverse;
}

export function invertChangesWithReport(
  file: ReplicaFile,
  changes: readonly Change[],
): InverseReport {
  const scratch = shareFile(file);
  const builder = new InverseBuilder(file);
  for (const c of changes) {
    const finish = builder.prepare(scratch, c);
    applyChanges(scratch, [c]);
    finish(scratch);
  }
  return builder.result();
}

/**
 * Builds an inverse while a caller walks a scratch copy: call `prepare` with
 * the state *before* each change, apply the change to the same object, call
 * the returned function with it. `original` must stay unmodified until
 * `result()`.
 *
 * Two passes run at the end:
 *   - changes that only touch shapes absent from `original` (created by the
 *     batch, deleted again by the inverse) are pruned;
 *   - groups whose geometry `reg-objects` recomputed are recomputed again at
 *     the very end (`reg-objects`), instead of setting `selrect`/`points`
 *     back with `mod-obj` — the JSON API rejects record-typed values in
 *     `mod-obj`. Only when the original geometry did not match its children
 *     is it restored with `mod-obj` (and reported in `inexact`).
 */
export class InverseBuilder {
  private readonly steps: Change[][] = [];
  readonly inexact: string[] = [];
  private readonly tail = new Map<string, { cref: ContainerRef; ids: Set<Uuid> }>();

  constructor(private readonly original: ReplicaFile) {}

  prepare(scratch: ReplicaFile, c: Change): (post: ReplicaFile) => void {
    if (c.type === 'reg-objects') {
      const finish = prepRegObjects(
        scratch,
        c,
        this.original,
        (cref, id) => {
          const key = cref.pageId ? `p:${cref.pageId}` : `c:${String(cref.componentId)}`;
          const entry = this.tail.get(key) ?? { cref, ids: new Set<Uuid>() };
          entry.ids.add(id);
          this.tail.set(key, entry);
        },
        this.inexact,
      );
      return (post) => void this.steps.push(finish(post));
    }
    const finish = prepare(scratch, c, this.inexact);
    return (post) => void this.steps.push(finish(post));
  }

  result(): InverseReport {
    const inverse = this.prune([...this.steps].reverse().flat());
    for (const { cref, ids } of this.tail.values()) {
      inverse.push(asChange({ type: 'reg-objects', ...cref, shapes: [...ids] }));
    }
    return { inverse, inexact: this.inexact };
  }

  private existedBefore(cref: ContainerRef, id: Uuid): boolean {
    return containerObjects(this.original, cref)?.[id] !== undefined;
  }

  private prune(changes: Change[]): Change[] {
    const out: Change[] = [];
    for (const c of changes) {
      const cref = c as unknown as ContainerRef;
      if (c.type === 'mod-obj' && !this.existedBefore(cref, c.id)) continue;
      if (c.type === 'reorder-children' && !this.existedBefore(cref, c.parentId)) continue;
      out.push(c);
    }
    return out;
  }
}

function ref(c: ContainerRef): ContainerRef {
  return c.pageId ? { pageId: c.pageId } : { componentId: c.componentId };
}

function prepare(pre: ReplicaFile, c: Change, inexact: string[]): Finish {
  switch (c.type) {
    case 'add-obj':
      return prepAddObj(pre, c);
    case 'del-obj':
      return prepDelObj(pre, c);
    case 'mod-obj':
      return prepModObj(pre, c);
    case 'mov-objects':
      return prepMovObjects(pre, c);
    case 'reorder-children':
      return prepReorder(pre, c);
    case 'reg-objects':
      return prepRegObjects(pre, c, null, () => undefined, inexact);
    case 'add-page':
    case 'mod-page':
    case 'del-page':
    case 'mov-page':
      return prepPage(pre, c);
    case 'add-color':
    case 'mod-color':
    case 'del-color':
      return prepColor(pre, c);
    case 'add-typography':
    case 'mod-typography':
    case 'del-typography':
      return prepTypography(pre, c);
    case 'add-component':
    case 'mod-component':
    case 'del-component':
    case 'restore-component':
      return prepComponent(pre, c, inexact);
    case 'set-token':
    case 'set-token-set':
    case 'set-token-theme':
    case 'set-tokens-status':
      return prepTokens(pre, c, inexact);
    case 'set-tokens-source': {
      const prev = (pre.data as unknown as { tokensSource?: Uuid }).tokensSource ?? null;
      return () => [asChange({ type: 'set-tokens-source', fileId: c.fileId, libraryId: prev })];
    }
    case 'set-own-tokens-status': {
      const prev = getOwnTokensStatus(pre);
      return () => [
        asChange({
          type: 'set-own-tokens-status',
          themeIds: prev ? [...prev.activeThemeIds] : null,
          setIds: prev ? [...prev.activeSetIds] : null,
        }),
      ];
    }
    case 'set-guide':
      return prepPageEntry(pre, c, 'guides', c.id, 'id');
    case 'set-flow':
      return prepPageEntry(pre, c, 'flows', c.id, 'id');
    case 'set-default-grid':
      return prepPageEntry(pre, c, 'defaultGrids', c.gridType, 'gridType');
    case 'set-plugin-data':
      return prepPluginData(pre, c);
    default: {
      const t = (c as { type: string }).type;
      if (t === 'purge-component') return prepComponent(pre, c, inexact);
      if (t === 'move-token-set' || t === 'move-token-set-group' || t === 'rename-token-set-group')
        return prepTokens(pre, c, inexact);
      throw new Error(`invertChanges: cannot invert change type '${t}'`);
    }
  }
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

function childList(s: ShapeRecord | undefined): Uuid[] {
  return (s?.['shapes'] as Uuid[] | undefined) ?? [];
}

/** add-obj changes that re-create `ids` (parent first) exactly as they were in `snap`. */
function readdShapes(snap: Map<Uuid, ShapeRecord>, order: Uuid[], cref: ContainerRef): Change[] {
  const out: Change[] = [];
  for (const id of order) {
    const s = snap.get(id);
    if (!s) continue;
    const parentId = (s.parentId ?? s.frameId) as Uuid;
    const parent = snap.get(parentId);
    const index = parent ? childList(parent).indexOf(id) : -1;
    out.push(
      asChange({
        type: 'add-obj',
        ...cref,
        id,
        obj: clone(s),
        parentId: s.parentId ?? null,
        frameId: s.frameId,
        index: index >= 0 ? index : null,
        ignoreTouched: true,
      }),
    );
  }
  return out;
}

/** Snapshot `ids` plus the parent of each (to know original indexes). */
function snapshot(objects: Objects, ids: Uuid[]): Map<Uuid, ShapeRecord> {
  const snap = new Map<Uuid, ShapeRecord>();
  for (const id of ids) {
    const s = objects[id];
    if (!s) continue;
    snap.set(id, clone(s));
    const pid = (s.parentId ?? s.frameId) as Uuid | undefined;
    if (pid && objects[pid] && !snap.has(pid)) snap.set(pid, clone(objects[pid]!));
  }
  return snap;
}

function remoteSyncedFix(objects: Objects, parentId: Uuid | undefined, cref: ContainerRef): Finish {
  const parent = parentId ? objects[parentId] : undefined;
  const had = parent?.remoteSynced === true;
  return (post) => {
    const now = parentId ? containerObjects(post, cref)?.[parentId] : undefined;
    if (!had || !now || now.remoteSynced === true) return [];
    return [
      asChange({
        type: 'mod-obj',
        ...cref,
        id: parentId,
        operations: [{ type: 'set-remote-synced', remoteSynced: true }],
      }),
    ];
  };
}

function prepAddObj(pre: ReplicaFile, c: AddObjChange): Finish {
  const cref = ref(c);
  const objects = containerObjects(pre, c);
  if (!objects) return () => [];
  const pid0 = c.parentId ?? c.frameId;
  const parentId = pid0 && objects[pid0] ? pid0 : ROOT_ID;
  const remote = remoteSyncedFix(objects, parentId, cref);
  const existing = objects[c.id];
  if (!existing) {
    return (post) => [
      asChange({ type: 'del-obj', ...cref, id: c.id, ignoreTouched: true }),
      ...remote(post),
    ];
  }
  // Re-adding an existing id replaces it; a later del-obj of it would also
  // remove whatever its new `shapes` list names. Snapshot all of that.
  const candidates = new Set<Uuid>([c.id, ...getChildrenIds(objects, c.id)]);
  for (const k of childList(c.obj as ShapeRecord)) {
    candidates.add(k);
    for (const d of getChildrenIds(objects, k)) candidates.add(d);
  }
  const ordered = preorder(objects, [...candidates]);
  const snap = snapshot(objects, ordered);
  return (post) => {
    const postObjects = containerObjects(post, c)!;
    const removed = new Set([c.id, ...getChildrenIds(postObjects, c.id)]);
    const restore = ordered.filter((id) => removed.has(id));
    return [
      asChange({ type: 'del-obj', ...cref, id: c.id, ignoreTouched: true }),
      ...readdShapes(snap, restore, cref),
      ...remote(post),
    ];
  };
}

/** `ids` sorted so every shape comes after its ancestors (stable otherwise). */
function preorder(objects: Objects, ids: Uuid[]): Uuid[] {
  const depth = (id: Uuid) => getParentIds(objects, id).length;
  return ids
    .map((id, i) => ({ id, i, d: depth(id) }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.id);
}

function prepDelObj(pre: ReplicaFile, c: DelObjChange): Finish {
  const cref = ref(c);
  const objects = containerObjects(pre, c);
  const target = objects?.[c.id];
  if (!objects || !target) return () => [];
  const ids = [c.id, ...getChildrenIds(objects, c.id)];
  const ordered = preorder(objects, ids);
  const snap = snapshot(objects, ordered);
  const parentId = (target.parentId ?? target.frameId) as Uuid;
  const remote = c.ignoreTouched ? () => [] : remoteSyncedFix(objects, parentId, cref);
  return (post) => [...readdShapes(snap, ordered, cref), ...remote(post)];
}

function prepModObj(pre: ReplicaFile, c: ModObjChange): Finish {
  const cref = ref(c);
  const shape = containerObjects(pre, c)?.[c.id];
  if (!shape) return () => [];
  const attrs: string[] = [];
  for (const op of c.operations) {
    const keys = op.type === 'set' ? [op.attr] : op.type === 'assign' ? Object.keys(op.value) : [];
    for (const k of keys.map(toCamel)) if (!attrs.includes(k)) attrs.push(k);
  }
  const prev = new Map(attrs.map((a) => [a, clone(shape[a])]));
  const prevTouched = clone(shape.touched);
  const prevRemote = shape.remoteSynced;
  const wasCopy = inComponentCopy(shape);
  return (post) => {
    const now = containerObjects(post, c)?.[c.id];
    if (!now) return [];
    const ops: ObjOperation[] = [];
    for (const a of [...attrs].reverse()) {
      ops.push({ type: 'set', attr: a, val: prev.get(a) ?? null, ignoreTouched: true });
    }
    if (!deepEqual(prevTouched ?? null, now.touched ?? null)) {
      // set-touched only sticks on copies; elsewhere restore it as a plain attr.
      if (wasCopy || !prevTouched) {
        ops.push({ type: 'set-touched', touched: (prevTouched as string[] | undefined) ?? null });
      } else {
        ops.push({ type: 'set', attr: 'touched', val: prevTouched, ignoreTouched: true });
      }
    }
    if ((prevRemote ?? null) !== (now.remoteSynced ?? null)) {
      ops.push({
        type: 'set-remote-synced',
        remoteSynced: (prevRemote as boolean | undefined) ?? null,
      });
    }
    return ops.length ? [asChange({ type: 'mod-obj', ...cref, id: c.id, operations: ops })] : [];
  };
}

function prepReorder(pre: ReplicaFile, c: ReorderChildrenChange): Finish {
  const cref = ref(c);
  const before = clone(childList(containerObjects(pre, c)?.[c.parentId]));
  return (post) => {
    const now = childList(containerObjects(post, c)?.[c.parentId]);
    if (deepEqual(before, now)) return [];
    return [
      asChange({
        type: 'reorder-children',
        ...cref,
        parentId: c.parentId,
        shapes: before,
        allowAlteringCopies: true,
      }),
    ];
  };
}

function prepMovObjects(pre: ReplicaFile, c: MovObjectsChange): Finish {
  const cref = ref(c);
  const objects = containerObjects(pre, c);
  if (!objects || movObjectsInvalidReason(objects, c)) return () => [];
  const prevParent = new Map(c.shapes.map((id) => [id, objects[id]!.parentId as Uuid]));
  const parents = [...new Set([...prevParent.values(), c.parentId])];
  const lists = new Map(parents.map((p) => [p, clone(childList(objects[p]))]));
  // frameIds the move will rewrite; restored if moving back does not.
  const touchedIds = new Set<Uuid>();
  for (const id of c.shapes)
    for (const d of [id, ...framedDescendants(objects, id)]) touchedIds.add(d);
  const prevFrames = new Map([...touchedIds].map((id) => [id, objects[id]?.frameId as Uuid]));
  return (post) => {
    const out: Change[] = [];
    for (const p of parents) {
      if (p === c.parentId) continue;
      const back = lists.get(p)!.filter((id) => prevParent.get(id) === p);
      if (back.length) {
        out.push(
          asChange({
            type: 'mov-objects',
            ...cref,
            parentId: p,
            shapes: back,
            allowAlteringCopies: true,
          }),
        );
      }
    }
    for (const p of parents) {
      out.push(
        asChange({
          type: 'reorder-children',
          ...cref,
          parentId: p,
          shapes: lists.get(p),
          allowAlteringCopies: true,
        }),
      );
    }
    // Simulate the moves back to find frameIds they would not restore.
    const frameFix = predictFrameIds(containerObjects(post, c)!, out);
    for (const id of touchedIds) {
      const want = prevFrames.get(id);
      if (want && frameFix.get(id) !== want) {
        out.push(
          asChange({
            type: 'mod-obj',
            ...cref,
            id,
            operations: [{ type: 'set', attr: 'frameId', val: want, ignoreTouched: true }],
          }),
        );
      }
    }
    return out;
  };
}

/** Descendants whose frameId a move rewrites (the walk stops at boards). */
function framedDescendants(objects: Objects, id: Uuid): Uuid[] {
  const s = objects[id];
  if (!s || s.type === 'frame') return [];
  return childList(s).flatMap((k) => [k, ...framedDescendants(objects, k)]);
}

/** frameIds after applying the mov-objects in `changes` to `objects` (no mutation). */
function predictFrameIds(objects: Objects, changes: Change[]): Map<Uuid, Uuid> {
  const parentOf = new Map<Uuid, Uuid>();
  const frameIdOf = new Map<Uuid, Uuid>();
  const get = (id: Uuid) => frameIdOf.get(id) ?? (objects[id]?.frameId as Uuid);
  const walk = (id: Uuid, fid: Uuid) => {
    frameIdOf.set(id, fid);
    const s = objects[id];
    if (!s || s.type === 'frame') return;
    for (const k of childList(s)) walk(k, fid);
  };
  for (const ch of changes) {
    if (ch.type !== 'mov-objects') continue;
    const p = objects[ch.parentId];
    if (!p) continue;
    const fid = p.type === 'frame' ? (p.id as Uuid) : get(ch.parentId);
    for (const id of ch.shapes) {
      parentOf.set(id, ch.parentId);
      walk(id, fid);
    }
  }
  const out = new Map<Uuid, Uuid>();
  for (const id of Object.keys(objects) as Uuid[]) out.set(id, get(id));
  return out;
}

const GEOMETRY_ATTRS = ['selrect', 'points', 'x', 'y', 'width', 'height', 'flipX', 'flipY'];
/** A bool's content is derived too (`update-bool-shape`). */
const BOOL_GEOMETRY_ATTRS = [...GEOMETRY_ATTRS, 'content'];

/** Does `group` in `file` already have the geometry `reg-objects` would compute from its children? */
function groupConsistent(file: ReplicaFile, cref: ContainerRef, id: Uuid): boolean {
  const objects = containerObjects(file, cref);
  const group = objects?.[id];
  if (!objects || !group) return false;
  const kids = childList(group)
    .map((k) => objects[k])
    .filter((x): x is ShapeRecord => !!x);
  if (kids.length === 0) return true;
  const probe = clone(group);
  if (group.type === 'bool') {
    // content stored by the WASM editor (its own algorithm) is not what
    // `reg-objects` recomputes: restore it as it was
    updateBoolShape(probe, objects);
    return sameContent(probe['content'], group['content']);
  }
  if (probe.maskedGroup) setMaskSelrect(probe, kids[0]);
  else updateGroupSelrect(probe, kids);
  return ['selrect', 'points', 'x', 'y', 'width', 'height'].every((a) =>
    closeAttrs(a, probe[a], group[a]),
  );
}

const attrsOf = (s: ShapeRecord) => (s.type === 'bool' ? BOOL_GEOMETRY_ATTRS : GEOMETRY_ATTRS);

/** Same path content to 1/1000 px (float32 strings and segment arrays alike). */
function sameContent(a: unknown, b: unknown): boolean {
  const pa = parsePathContent(a as never);
  const pb = parsePathContent(b as never);
  return (
    pa.length === pb.length &&
    pa.every((sa, i) => {
      const sb = pb[i]!;
      if (sa.command !== sb.command) return false;
      const ka = (sa.params ?? {}) as Record<string, number>;
      const kb = (sb.params ?? {}) as Record<string, number>;
      return Object.keys(ka).every((k) => Math.abs(ka[k]! - (kb[k] ?? NaN)) < 1e-3);
    })
  );
}

function prepRegObjects(
  pre: ReplicaFile,
  c: RegObjectsChange,
  original: ReplicaFile | null,
  recomputeAtEnd: (cref: ContainerRef, id: Uuid) => void,
  inexact: string[],
): Finish {
  const cref = ref(c);
  const objects = containerObjects(pre, c);
  if (!objects) return () => [];
  const groups = new Set<Uuid>();
  for (const id of c.shapes) {
    for (const cand of [id, ...getParentIds(objects, id)]) {
      const t = objects[cand]?.type;
      if (t === 'group' || t === 'bool') groups.add(cand);
    }
  }
  const explicit = new Set<Uuid>();
  for (const g of groups) {
    if (original && containerObjects(original, cref)?.[g] === undefined) continue; // created by the batch
    if (original && groupConsistent(original, cref, g)) recomputeAtEnd(cref, g);
    else explicit.add(g);
  }
  const prev = new Map(
    [...explicit].map((g) => [
      g,
      Object.fromEntries(attrsOf(objects[g]!).map((a) => [a, clone(objects[g]![a])])),
    ]),
  );
  return (post) => {
    const out: Change[] = [];
    const postObjects = containerObjects(post, c)!;
    for (const [g, attrs] of prev) {
      const now = postObjects[g];
      if (!now) continue;
      const ops: ObjOperation[] = [];
      for (const a of attrsOf(now)) {
        if (!deepEqual(attrs[a] ?? null, now[a] ?? null)) {
          ops.push({ type: 'set', attr: a, val: attrs[a] ?? null, ignoreTouched: true });
        }
      }
      if (ops.length) {
        out.push(asChange({ type: 'mod-obj', ...cref, id: g, operations: ops }));
        if (original) {
          inexact.push(
            `group ${String(now.name ?? g)} had geometry not matching its children; undo restores it with mod-obj selrect/points, which the JSON API rejects (needs Transit)`,
          );
        }
      }
    }
    return out;
  };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function prepPage(pre: ReplicaFile, c: Change): Finish {
  const cc = c as unknown as Rec;
  const pageId = (cc['id'] ?? (cc['page'] as Rec | undefined)?.['id']) as Uuid;
  const page = clone(pre.data.pagesIndex[pageId]) as unknown as Rec | undefined;
  const index = pre.data.pages.indexOf(pageId);
  const restore = (): Change[] =>
    page
      ? [
          asChange({
            type: 'add-page',
            page: { ...clone(page), index: index >= 0 ? index : undefined },
          }),
        ]
      : [];
  switch (c.type) {
    case 'add-page':
      return () =>
        page
          ? [asChange({ type: 'del-page', id: pageId }), ...restore()]
          : [asChange({ type: 'del-page', id: pageId })];
    case 'del-page':
      return () => restore();
    case 'mod-page':
      return () => {
        if (!page) return [];
        const inv: Rec = { type: 'mod-page', id: pageId };
        if (typeof cc['name'] === 'string') inv['name'] = page['name'];
        for (const k of ['background', 'backgroundToken', 'pixelGridColor', 'pixelGridOpacity']) {
          if (k in cc && cc[k] !== undefined) inv[k] = page[k] ?? null;
        }
        return [asChange(inv)];
      };
    case 'mov-page':
      return (post) => {
        if (index < 0) return [asChange({ type: 'del-page', id: pageId })];
        const now = post.data.pages.indexOf(pageId);
        if (now === index) return [];
        return [asChange({ type: 'mov-page', id: pageId, index: indexToLandAt(now, index) })];
      };
    default:
      return () => [];
  }
}

/** set-guide / set-flow / set-default-grid: put the previous entry back (or remove it). */
function prepPageEntry(
  pre: ReplicaFile,
  c: Change,
  map: 'guides' | 'flows' | 'defaultGrids',
  key: string,
  keyField: 'id' | 'gridType',
): Finish {
  const cc = c as unknown as Rec;
  const pageId = cc['pageId'] as Uuid;
  const page = pre.data.pagesIndex[pageId] as unknown as Rec | undefined;
  if (!page) return () => [];
  const prev = clone((page[map] as Rec | undefined)?.[key]);
  return (post) => {
    const now = (
      (post.data.pagesIndex[pageId] as unknown as Rec | undefined)?.[map] as Rec | undefined
    )?.[key];
    if (deepEqual(prev ?? null, now ?? null)) return [];
    return [asChange({ type: c.type, pageId, [keyField]: key, params: prev ?? null })];
  };
}

function prepPluginData(pre: ReplicaFile, c: Change): Finish {
  const cc = c as unknown as Rec;
  const ns = cc['namespace'] as string;
  const key = cc['key'] as string;
  const read = (f: ReplicaFile) =>
    ((pluginDataTarget(f, cc)?.['pluginData'] as Rec | undefined)?.[ns] as Rec | undefined)?.[key];
  const prev = clone(read(pre));
  return (post) => {
    if (deepEqual(prev ?? null, read(post) ?? null)) return [];
    return [asChange({ ...cc, value: prev ?? null })];
  };
}

// ---------------------------------------------------------------------------
// Colors / typographies
// ---------------------------------------------------------------------------

function prepColor(pre: ReplicaFile, c: Change): Finish {
  const cc = c as unknown as Rec;
  const id = (cc['id'] ?? (cc['color'] as Rec)['id']) as Uuid;
  const prev = clone((pre.data.colors as Rec | undefined)?.[id]);
  return (post) => {
    const now = (post.data.colors as Rec | undefined)?.[id];
    if (deepEqual(prev, now)) return [];
    if (!prev) return [asChange({ type: 'del-color', id })];
    return [asChange({ type: now ? 'mod-color' : 'add-color', color: prev })];
  };
}

function prepTypography(pre: ReplicaFile, c: Change): Finish {
  const cc = c as unknown as Rec;
  const id = (cc['id'] ?? (cc['typography'] as Rec)['id']) as Uuid;
  const prev = clone((pre.data.typographies as Rec | undefined)?.[id]);
  return (post) => {
    const now = (post.data.typographies as Rec | undefined)?.[id];
    if (deepEqual(prev, now)) return [];
    if (!prev) return [asChange({ type: 'del-typography', id })];
    // add-typography replaces the whole entry; mod-typography would merge.
    return [asChange({ type: 'add-typography', typography: prev })];
  };
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function componentsOf(f: ReplicaFile): Rec {
  return ((f.data as unknown as Rec)['components'] as Rec | undefined) ?? {};
}

/** Component records equal, ignoring the server's `modifiedAt` stamp. */
function sameComponent(a: unknown, b: unknown): boolean {
  const strip = (x: unknown) => {
    if (!x || typeof x !== 'object') return x ?? null;
    const { modifiedAt: _m, ...rest } = x as Rec;
    return rest;
  };
  return deepEqual(strip(a), strip(b));
}

function prepComponent(pre: ReplicaFile, c: Change, inexact: string[]): Finish {
  const id = (c as unknown as { id: Uuid }).id;
  const prev = clone(componentsOf(pre)[id]) as Rec | undefined;
  return (post) => {
    const now = componentsOf(post)[id] as Rec | undefined;
    if (sameComponent(prev, now)) return [];
    if (!prev) return [asChange({ type: 'del-component', id, skipUndelete: true })];
    const inv = restoreComponentRecord(prev, post);
    if (!componentRestoredBy(post, inv, prev)) {
      inexact.push(`undo of ${c.type} cannot restore component "${String(prev['name'])}" exactly`);
    }
    return inv;
  };
}

/**
 * Apply `changes` to a copy of `post`'s component records (page objects
 * are shared, read only) and tell whether component `prev.id` ends up as
 * `prev`.
 */
function componentRestoredBy(post: ReplicaFile, changes: Change[], prev: Rec): boolean {
  const mini = componentScratch(post);
  applyChanges(mini, changes);
  return sameComponent(componentsOf(mini)[prev['id'] as string], prev);
}

function componentScratch(post: ReplicaFile): ReplicaFile {
  return {
    ...post,
    data: { ...post.data, components: clone(componentsOf(post)) } as never,
  };
}

/**
 * `mod-component` that sets every field of `prev` a mod-component can set.
 * Penpot's mod-component removes `annotation` / `variantId` /
 * `variantProperties` it does not carry, so they always travel.
 */
export function fullModComponent(prev: Rec, objects?: unknown, now?: Rec): Change {
  const mod: Rec = {
    type: 'mod-component',
    id: prev['id'],
    name: prev['name'],
    path: (prev['path'] as string | undefined) ?? '',
  };
  // Not in Penpot's mod-component schema, so only Transit types them (over
  // JSON they would be stored as strings): sent only when they must change.
  for (const k of ['mainInstanceId', 'mainInstancePage']) {
    if (prev[k] !== undefined && prev[k] !== null && (!now || now[k] !== prev[k])) mod[k] = prev[k];
  }
  for (const k of ['annotation', 'variantId']) {
    if (prev[k] !== undefined && prev[k] !== null) mod[k] = prev[k];
  }
  if (prev['variantProperties'] !== undefined && prev['variantProperties'] !== null)
    mod['variantProperties'] = clone(prev['variantProperties']);
  if (objects !== undefined) mod['objects'] = clone(objects);
  return asChange(mod);
}

/**
 * Changes that leave component `prev.id` exactly as `prev` (modulo server
 * timestamps), starting from `post` (the file as it is when they apply; when
 * omitted, the component is assumed absent). Uses Penpot's own pairs where
 * they are exact: a live component soft-deleted comes back with
 * `restore-component {id, pageId}` (what Penpot's undo sends), a deleted one
 * restored goes back with a soft `del-component`; then a `mod-component`
 * with every field (and the stored `objects` when they differ) only if still
 * needed. `add-component` only when the record is gone (it replaces a
 * record, which `simulate` flags on an existing one).
 */
export function restoreComponentRecord(prev: Rec, post?: ReplicaFile): Change[] {
  const id = prev['id'] as Uuid;
  const scratch: ReplicaFile = post
    ? componentScratch(post)
    : ({ data: { pages: [], pagesIndex: {}, components: {} }, tokens: null } as never);
  const out: Change[] = [];
  const push = (...cs: Change[]) => {
    applyChanges(scratch, cs);
    out.push(...cs);
  };
  const cur = () => componentsOf(scratch)[id] as Rec | undefined;
  const done = () => sameComponent(cur(), prev);
  let now = cur();
  if (!now) {
    const add: AddComponentWire = {
      type: 'add-component',
      id,
      name: prev['name'] as string,
      path: (prev['path'] as string | undefined) ?? '',
      mainInstanceId: prev['mainInstanceId'] as Uuid,
      mainInstancePage: prev['mainInstancePage'] as Uuid,
    };
    if (prev['annotation']) add.annotation = prev['annotation'] as string;
    if (prev['variantId']) add.variantId = prev['variantId'] as Uuid;
    if (prev['variantProperties'])
      add.variantProperties = clone(prev['variantProperties']) as never;
    push(asChange(add));
    now = cur()!;
  }
  if (!!now['deleted'] !== !!prev['deleted']) {
    push(
      prev['deleted']
        ? asChange({ type: 'del-component', id })
        : asChange({ type: 'restore-component', id, pageId: prev['mainInstancePage'] as Uuid }),
    );
  }
  if (done()) return out;
  const objects = deepEqual(cur()?.['objects'] ?? null, prev['objects'] ?? null)
    ? undefined
    : (prev['objects'] ?? null);
  push(fullModComponent(prev, objects, cur()));
  return out;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** set-token-set attrs that recreate `set` with its tokens, in order (needs Transit: see `restoreSetChanges`). */
export function fullSetAttrs(set: TokenSetModel): Rec {
  const tokens: Rec = {};
  for (const t of set.tokens) tokens[t.name] = clone(t);
  return { id: set.id, name: set.name, description: set.description ?? '', tokens };
}

/**
 * Changes that leave set `set.id` exactly as `set` (name, description,
 * tokens in order) and that also work over the JSON API: `set-token-set`
 * without `tokens` (which empties the set — Penpot replaces it) followed by
 * one `set-token` per token. A `tokens` map inside `set-token-set` cannot
 * travel as JSON (its keys are keywordised and its tokens need server-side
 * fields), so we never send one.
 */
export function restoreSetChanges(set: TokenSetModel): Change[] {
  return [
    asChange({
      type: 'set-token-set',
      id: set.id,
      attrs: { id: set.id, name: set.name, description: set.description ?? '' },
    }),
    ...set.tokens.map((t) =>
      asChange({ type: 'set-token', setId: set.id, tokenId: t.id, attrs: clone(t) }),
    ),
  ];
}

function fullThemeAttrs(t: TokenThemeModel): Rec {
  const out: Rec = {
    id: t.id,
    name: t.name,
    group: t.group ?? '',
    description: t.description ?? '',
    isSource: t.isSource ?? false,
    sets: [...t.sets],
  };
  if (t.externalId !== undefined) out['externalId'] = t.externalId;
  return out;
}

function libOf(f: ReplicaFile): TokensLibModel {
  return f.tokens ?? { sets: [], themes: [], activeThemes: [] };
}

function tokensMini(f: ReplicaFile): ReplicaFile {
  return {
    ...f,
    data: { pages: [], pagesIndex: {}, tokensStatus: clone(getTokensStatus(f)) } as never,
    tokens: clone(f.tokens),
  };
}

function libsEqual(a: TokensLibModel | null, b: TokensLibModel | null): boolean {
  const norm = (l: TokensLibModel | null) =>
    l && {
      sets: l.sets,
      themes: l.themes.map((t) => ({ ...t, sets: [...t.sets].sort() })),
      activeThemes: [...l.activeThemes].sort(),
    };
  return deepEqual(norm(a), norm(b));
}

function prepTokens(pre: ReplicaFile, c: Change, inexact: string[]): Finish {
  // Snapshot now: `pre` is the scratch copy and is mutated before `finish` runs.
  const before = tokensMini(pre);
  const preLib = libOf(before);
  return (post) => {
    const postLib = libOf(post);
    let inv: Change[];
    switch (c.type) {
      case 'set-token':
        inv = invSetToken(preLib, postLib, c);
        break;
      case 'set-token-set':
        inv = invSetTokenSet(preLib, postLib, c);
        break;
      case 'set-token-theme':
        inv = invSetTokenTheme(preLib, postLib, c);
        break;
      case 'set-tokens-status': {
        const st = getTokensStatus(before);
        inv = [
          asChange({
            type: 'set-tokens-status',
            themeIds: [...(st?.activeThemeIds ?? [])],
            setIds: [...(st?.activeSetIds ?? [])],
          }),
        ];
        break;
      }
      default: {
        const mv = c as unknown as MoveTokenSetChange;
        const t = (c as { type: string }).type;
        inv = [];
        if (t === 'rename-token-set-group' || t === 'move-token-set-group') {
          inv = invSetGroup(preLib, postLib, c);
        } else if (mv.type === 'move-token-set') {
          const from = mv.fromPath.join('/');
          const to = mv.toPath.join('/');
          const moved = preLib.sets.find((x) => x.name === from);
          if (
            moved &&
            from !== to &&
            postLib.sets.some((x) => x.id === moved.id && x.name === to)
          ) {
            inv = [
              asChange({
                type: 'move-token-set',
                fromPath: mv.toPath,
                toPath: mv.fromPath,
                beforePath: null,
                beforeGroup: null,
              }),
            ];
          }
        } else inexact.push(`${(c as { type: string }).type}: not inverted`);
      }
    }
    // Verify on a copy of the token library and fix the set order if needed.
    const sim = tokensMini(post);
    applyChanges(sim, inv);
    if (before.tokens && !libsEqual(sim.tokens, before.tokens)) {
      const fix = setOrderFix(before.tokens!, sim.tokens!);
      if (fix.length) {
        applyChanges(sim, fix);
        inv = [...inv, ...fix];
      }
      if (!libsEqual(sim.tokens, before.tokens)) {
        inexact.push(describeLibDiff(c, before.tokens!, sim.tokens!));
      }
    }
    return inv;
  };
}

function findToken(lib: TokensLibModel, setId: Uuid, tokenId: Uuid) {
  const set = lib.sets.find((s) => s.id === setId);
  return { set, token: set?.tokens.find((t) => t.id === tokenId) };
}

function invSetToken(preLib: TokensLibModel, postLib: TokensLibModel, c: SetTokenChange): Change[] {
  const { set: preSet, token: prevToken } = findToken(preLib, c.setId, c.tokenId);
  if (!preSet) return [];
  const postSet = postLib.sets.find((s) => s.id === c.setId);
  const restoreSet = () => restoreSetChanges(preSet);
  if (!c.attrs) {
    if (!prevToken) return [];
    const last = preSet.tokens[preSet.tokens.length - 1]?.id === prevToken.id;
    return last
      ? [
          asChange({
            type: 'set-token',
            setId: c.setId,
            tokenId: c.tokenId,
            attrs: clone(prevToken),
          }),
        ]
      : restoreSet();
  }
  if (!prevToken) {
    const created = postSet?.tokens.find((t) => !preSet.tokens.some((p) => p.id === t.id));
    if (!created) return [];
    if (preSet.tokens.some((t) => t.name === created.name)) return restoreSet();
    return [asChange({ type: 'set-token', setId: c.setId, tokenId: created.id, attrs: null })];
  }
  if (postSet && postSet.tokens.length !== preSet.tokens.length) return restoreSet();
  return [
    asChange({ type: 'set-token', setId: c.setId, tokenId: c.tokenId, attrs: clone(prevToken) }),
  ];
}

/**
 * Undo of a group rename / move: the same change back (the group returns to
 * its place: Penpot inserts the renamed sets where the old ones were), plus
 * every set the forward change overwrote (a set already at a target name is
 * replaced by the moved one). `setOrderFix` runs after it.
 */
function invSetGroup(preLib: TokensLibModel, postLib: TokensLibModel, c: Change): Change[] {
  const cc = c as unknown as Rec;
  let from: string[];
  let to: string[];
  if (cc['type'] === 'rename-token-set-group') {
    from = cc['setGroupPath'] as string[];
    to = [...from.slice(0, -1), cc['setGroupFname'] as string];
  } else {
    from = cc['fromPath'] as string[];
    to = cc['toPath'] as string[];
  }
  const out: Change[] = [];
  const moved = setsInGroup(preLib, from);
  const fromStr = from.join('/');
  const toStr = to.join('/');
  if (moved.length && fromStr !== toStr && postLib.sets.some((s) => s.id === moved[0]!.id)) {
    out.push(
      cc['type'] === 'rename-token-set-group'
        ? asChange({
            type: 'rename-token-set-group',
            setGroupPath: to,
            setGroupFname: from.at(-1)!,
          })
        : asChange({
            type: 'move-token-set-group',
            fromPath: to,
            toPath: from,
            beforePath: null,
            beforeGroup: null,
          }),
    );
  }
  const targets = new Set(moved.map((s) => toStr + s.name.slice(fromStr.length)));
  const ids = new Set(moved.map((s) => s.id));
  for (const clobbered of preLib.sets.filter((s) => targets.has(s.name) && !ids.has(s.id))) {
    out.push(...restoreSetChanges(clobbered));
    for (const t of themesReferencing(preLib, clobbered.name))
      out.push(asChange({ type: 'set-token-theme', id: t.id, attrs: fullThemeAttrs(t) }));
  }
  return out;
}

function themesReferencing(lib: TokensLibModel, name: string): TokenThemeModel[] {
  return lib.themes.filter((t) => t.sets.includes(name));
}

function invSetTokenSet(
  preLib: TokensLibModel,
  postLib: TokensLibModel,
  c: SetTokenSetChange,
): Change[] {
  const prevSet = preLib.sets.find((s) => s.id === c.id);
  const restoreThemes = (name: string) =>
    themesReferencing(preLib, name).map((t) =>
      asChange({ type: 'set-token-theme', id: t.id, attrs: fullThemeAttrs(t) }),
    );
  if (!c.attrs) {
    if (!prevSet) return [];
    return [...restoreSetChanges(prevSet), ...restoreThemes(prevSet.name)];
  }
  if (!prevSet) {
    const created = postLib.sets.find((s) => !preLib.sets.some((p) => p.id === s.id));
    if (!created) return [];
    const out: Change[] = [asChange({ type: 'set-token-set', id: created.id, attrs: null })];
    const replaced = preLib.sets.find((s) => s.name === created.name);
    if (replaced) out.push(...restoreSetChanges(replaced));
    out.push(...restoreThemes(created.name));
    return out;
  }
  const out: Change[] = restoreSetChanges(prevSet);
  const postSet = postLib.sets.find((s) => s.id === c.id);
  const newName = normalizeSetName((c.attrs as { name: string }).name);
  const clobbered = preLib.sets.find((s) => s.id !== c.id && s.name === newName);
  if (clobbered && postSet && postSet.name !== prevSet.name) {
    out.push(...restoreSetChanges(clobbered));
  }
  return out;
}

function invSetTokenTheme(
  preLib: TokensLibModel,
  postLib: TokensLibModel,
  c: SetTokenThemeChange,
): Change[] {
  const prev = preLib.themes.find((t) => t.id === c.id);
  if (!c.attrs) {
    if (!prev) return [];
    return [asChange({ type: 'set-token-theme', id: c.id, attrs: fullThemeAttrs(prev) })];
  }
  if (!prev) {
    const created = postLib.themes.find((t) => !preLib.themes.some((p) => p.id === t.id));
    if (!created) return [];
    const out: Change[] = [asChange({ type: 'set-token-theme', id: created.id, attrs: null })];
    const replaced = preLib.themes.find(
      (t) => (t.group ?? '') === (created.group ?? '') && t.name === created.name,
    );
    if (replaced)
      out.push(
        asChange({ type: 'set-token-theme', id: replaced.id, attrs: fullThemeAttrs(replaced) }),
      );
    return out;
  }
  return [asChange({ type: 'set-token-theme', id: c.id, attrs: fullThemeAttrs(prev) })];
}

/**
 * move-token-set / move-token-set-group changes that put the set tree back
 * in `want`'s order, level by level: on every group whose children (sets
 * and sub-groups) are the same but in another order, each child is placed,
 * last to first, before its desired next sibling (a set before a group uses
 * `beforeGroup: true`). Levels whose children differ are left alone (the
 * caller reports what is still different).
 */
function setOrderFix(want: TokensLibModel, have: TokensLibModel): Change[] {
  const out: Change[] = [];
  const wantLevels = setTreeLevels(want);
  const haveLevels = setTreeLevels(have);
  for (const [level, keys] of wantLevels) {
    const cur = haveLevels.get(level);
    if (!cur || deepEqual(cur, keys)) continue;
    if (cur.length !== keys.length || [...cur].sort().join('|') !== [...keys].sort().join('|'))
      continue;
    const base = level === '' ? [] : level.split('/');
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i]!;
      const next = keys[i + 1];
      const path = [...base, key.slice(2)];
      // Penpot requires both keys, even when null.
      const move: MoveTokenSetChange = {
        type: key.startsWith('G-') ? 'move-token-set-group' : 'move-token-set',
        fromPath: path,
        toPath: path,
        beforePath: next ? [...base, next.slice(2)] : null,
        beforeGroup: next ? next.startsWith('G-') : null,
      };
      out.push(asChange(move));
    }
  }
  return out;
}

function describeLibDiff(c: Change, want: TokensLibModel, have: TokensLibModel): string {
  const parts: string[] = [];
  if (
    !deepEqual(
      want.sets.map((s) => s.name),
      have.sets.map((s) => s.name),
    )
  )
    parts.push('token set order');
  const wt = want.themes.map(themePath);
  const ht = have.themes.map(themePath);
  if (!deepEqual(wt, ht)) parts.push('token theme order');
  if (!deepEqual([...want.activeThemes].sort(), [...have.activeThemes].sort()))
    parts.push('legacy activeThemes');
  if (parts.length === 0) parts.push('token library details');
  return `undo of ${c.type} cannot restore ${parts.join(', ')} exactly`;
}
