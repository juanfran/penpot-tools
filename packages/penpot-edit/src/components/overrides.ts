/**
 * Overrides on component copies: set attributes (the backend and our local
 * applier mark the attribute's sync group in `touched`), reset them back to
 * the main, and detach a copy from its component.
 *
 * Spec: `set-shape-attr` (types/container.cljc), `generate-sync-shape-direct`
 * with `reset? true` and `update-attrs` / `compare-children` /
 * `add-shape-to-instance` / `remove-shape` / `move-shape`
 * (logic/libraries.cljc), `generate-detach-instance` and
 * `generate-advance-nesting-level` (same file). Confirmed in the editor
 * (README "Oracle").
 */
import { randomUUID } from 'node:crypto';
import { resizeShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import type { ObjOperation } from '@penpot-tools/penpot-model';
import { closeAttrs, SYNC_ATTRS } from '../apply/touched.ts';
import { deepEqual } from '../apply/util.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { movedShape, selrectXY } from './geometry.ts';
import { SWAP_KEEP_ATTRS } from './instantiate.ts';
import {
  childIds,
  ComponentError,
  componentShape,
  findRefShape,
  getChildrenIds,
  getSwapSlot,
  hasCopyParent,
  hasLayout,
  inCopy,
  isInstanceHead,
  isMainInstance,
  libraryMap,
  locateShape,
  normalTouched,
  parentsOf,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type ComponentContainer,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';

/** Penpot `updatable-attrs`: synced attrs minus swap-keep ones and grid cells. */
export const UPDATABLE_ATTRS: readonly string[] = Object.keys(SYNC_ATTRS).filter(
  (a) => !(SWAP_KEEP_ATTRS as readonly string[]).includes(a) && a !== 'layoutGridCells',
);

const FLEX_CHILD_ATTRS = SWAP_KEEP_ATTRS.filter((a) => a !== 'interactions');
const DRIFTING = new Set(['x', 'y', 'width', 'height', 'selrect', 'points']);

/** Penpot `attr-equal?` (libraries.cljc). */
export function attrEqual(attr: string, origin: Rec, dest: Rec): boolean {
  const a = origin[attr];
  const b = dest[attr];
  if (deepEqual(a ?? null, b ?? null)) return true;
  if (attr === 'points') {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && closeAttrs(attr, a, b);
  }
  if (DRIFTING.has(attr)) return closeAttrs(attr, a, b);
  if (attr === 'positionData') {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && closeAttrs(attr, a, b);
  }
  if (attr === 'constraintsH') return (a ?? 'left') === (b ?? 'left');
  if (attr === 'constraintsV') return (a ?? 'top') === (b ?? 'top');
  return false;
}

// ---------------------------------------------------------------------------
// planOverride
// ---------------------------------------------------------------------------

export interface OverrideOptions {
  /**
   * Text position data for a changed text (from penpot-text's measurer).
   * Without it the stale one is cleared and Penpot lays the text out again
   * when the file is opened.
   */
  positionData?: unknown[];
}

type Leaf = Rec & { text?: string };

/** Replace the text of a Penpot text `content`, keeping every style attr (fontId, …). */
export function replaceTextKeepingStyle(content: unknown, text: string): Rec {
  const root = structuredClone(content ?? {}) as Rec;
  const sets = (root['children'] as Rec[] | undefined) ?? [];
  const set = sets[0] ?? { type: 'paragraph-set', children: [] };
  const paragraphs = (set['children'] as Rec[] | undefined) ?? [];
  const lines = text.split('\n');
  const out: Rec[] = lines.map((line, i) => {
    const p = structuredClone(
      paragraphs[Math.min(i, paragraphs.length - 1)] ?? { type: 'paragraph', children: [] },
    ) as Rec;
    const leaves = (p['children'] as Leaf[] | undefined) ?? [];
    const leaf: Leaf = { ...structuredClone(leaves[0]), text: line };
    p['children'] = [leaf];
    return p;
  });
  set['children'] = out;
  root['children'] = [set, ...sets.slice(1)];
  if (!root['type']) root['type'] = 'root';
  return root;
}

/**
 * Override attributes of a shape inside a component copy. `attrs` are
 * camelCase shape attrs (`fills`, `strokes`, `hidden`, `name`, `content`…)
 * plus three conveniences: `text` (replace a text's characters, keeping its
 * font ids and styles), `x`/`y` (move the shape and its children) and
 * `width`/`height` (resize the shape). No `ignoreTouched`: Penpot marks each
 * attr's sync group in `touched`, so the override survives library syncs.
 */
export function planOverride(
  file: ReplicaFile,
  copyShapeId: Uuid,
  attrs: Rec,
  opts: OverrideOptions = {},
): WritePlan {
  const { pageId, shape } = locateShape(file, copyShapeId);
  if (!inCopy(shape)) {
    throw new ComponentError(
      isMainInstance(shape)
        ? `"${String(shape.name)}" is a component main: edit it directly (copies follow)`
        : `"${String(shape.name)}" is not inside a component copy`,
    );
  }
  const b = new PlanBuilder(file);
  const rest: Rec = { ...attrs };
  if ('text' in rest) {
    if (shape.type !== 'text') throw new ComponentError(`"${String(shape.name)}" is not a text`);
    rest['content'] = replaceTextKeepingStyle(shape['content'], String(rest['text']));
    delete rest['text'];
  }
  const geo: Rec = {};
  for (const k of ['x', 'y', 'width', 'height']) {
    if (k in rest) {
      geo[k] = rest[k];
      delete rest[k];
    }
  }
  if ('content' in rest && shape.type === 'text' && !deepEqual(rest['content'], shape['content'])) {
    if (opts.positionData) rest['positionData'] = opts.positionData;
    else if (shape['positionData'] !== undefined) {
      rest['positionData'] = null;
      b.warn(
        `text "${String(shape.name)}": position data cleared; Penpot lays the text out again when the file is opened (pass positionData from penpot-text to avoid it)`,
      );
    }
  }
  b.setAttrs(pageId, copyShapeId, rest);
  if ('width' in geo || 'height' in geo) {
    const cur = b.shape(pageId, copyShapeId)!;
    const patch = resizeShape(
      cur as unknown as StoredGeometry,
      Number(geo['width'] ?? cur.width),
      Number(geo['height'] ?? cur.height),
    );
    b.setAttrs(pageId, copyShapeId, patch as unknown as Rec);
    if (childIds(cur).length) {
      b.warn(
        `"${String(cur.name)}" was resized but its children were not (constraints are not applied)`,
      );
    }
  }
  if ('x' in geo || 'y' in geo) {
    const cur = b.shape(pageId, copyShapeId)!;
    const at = selrectXY(cur);
    const dx = Number(geo['x'] ?? at.x) - at.x;
    const dy = Number(geo['y'] ?? at.y) - at.y;
    const objects = b.objects(pageId);
    for (const id of [copyShapeId, ...getChildrenIds(objects, copyShapeId)]) {
      const s = b.shape(pageId, id)!;
      const m = movedShape(s, dx, dy);
      const patch: Rec = {};
      for (const k of ['selrect', 'points', 'x', 'y', 'content', 'positionData']) {
        if (m[k] !== undefined && (k !== 'content' || s.type === 'path' || s.type === 'bool'))
          patch[k] = m[k];
      }
      b.setAttrs(pageId, id, patch);
    }
  }
  if (b.changes.length === 0) b.warn('nothing to change: the copy already has those values');
  b.rootIds.push(copyShapeId);
  return b.finish();
}

// ---------------------------------------------------------------------------
// Reset overrides
// ---------------------------------------------------------------------------

interface SyncCtx {
  b: PlanBuilder;
  pageId: Uuid;
  libs: Map<Uuid, ReplicaFile>;
  rootInst: ShapeRecord;
  rootMain: ShapeRecord;
  initialRoot: boolean;
}

function reposition(ctx: SyncCtx, main: ShapeRecord): ShapeRecord {
  const a = selrectXY(ctx.rootMain);
  const d = selrectXY(ctx.rootInst);
  return movedShape(main, d.x - a.x, d.y - a.y);
}

function parentGroups(objects: Objects, id: Uuid): Uuid[] {
  return parentsOf(objects, id)
    .filter((p) => p.type === 'group' || p.type === 'bool')
    .map((p) => p.id as Uuid);
}

/** Penpot `update-attrs` with omit-touched? = false, plus the head checks and tokens. */
function resetAttrs(ctx: SyncCtx, inst: ShapeRecord, main: ShapeRecord): void {
  const { b, pageId } = ctx;
  const origin = reposition(ctx, main) as Rec;
  const dest = inst as Rec;
  const touched = touchedOf(inst);
  const ops: ObjOperation[] = [];
  for (const attr of UPDATABLE_ATTRS) {
    if (attrEqual(attr, origin, dest)) continue;
    let val = origin[attr];
    if (attr === 'positionData' && inst.type === 'text' && touched.includes('geometry-group'))
      val = null;
    if (deepEqual(val ?? null, dest[attr] ?? null)) continue;
    ops.push({
      type: 'set',
      attr,
      val: val === undefined ? null : structuredClone(val),
      ignoreTouched: true,
    });
  }
  if (ops.length) {
    b.ops(pageId, inst.id as Uuid, ops);
    const groups = parentGroups(b.objects(pageId), inst.id as Uuid);
    if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups });
  }
  // check-detached-main / check-swapped-main
  if (
    inst.shapeRef === main.id &&
    isInstanceHead(inst) &&
    !inst.componentRoot &&
    !isInstanceHead(main)
  ) {
    b.setAttrs(
      pageId,
      inst.id as Uuid,
      { componentRoot: null, componentFile: null, componentId: null, mainInstance: null },
      { ignoreTouched: true },
    );
  } else if (
    inst.shapeRef === main.id &&
    isInstanceHead(inst) &&
    isInstanceHead(main) &&
    (inst.componentId !== main.componentId || inst.componentFile !== main.componentFile)
  ) {
    b.setAttrs(
      pageId,
      inst.id as Uuid,
      { componentId: main.componentId, componentFile: main.componentFile },
      { ignoreTouched: true },
    );
  }
  const now = b.shape(pageId, inst.id as Uuid)!;
  if (!deepEqual(now['appliedTokens'] ?? {}, main['appliedTokens'] ?? {})) {
    b.setAttrs(
      pageId,
      inst.id as Uuid,
      { appliedTokens: main['appliedTokens'] ?? null },
      { ignoreTouched: true, force: true },
    );
  }
}

function flexChildAttrs(
  ctx: SyncCtx,
  inst: ShapeRecord,
  main: ShapeRecord,
  mainCC: ComponentContainer,
): void {
  const { b, pageId } = ctx;
  const patch: Rec = {};
  for (const k of ['layoutItemHSizing', 'layoutItemVSizing']) {
    const v = main[k];
    if ((v === 'auto' || v === 'fix') && inst[k] !== v) patch[k] = v;
  }
  b.setAttrs(pageId, inst.id as Uuid, patch, { ignoreTouched: true });
  for (const cid of childIds(b.shape(pageId, inst.id as Uuid))) {
    const child = b.shape(pageId, cid);
    if (!child) continue;
    const slot = getSwapSlot(child);
    const childMain =
      (child.shapeRef ? mainCC.objects[child.shapeRef as Uuid] : undefined) ??
      (slot ? mainCC.objects[slot] : undefined);
    if (!childMain) continue;
    const cp: Rec = {};
    for (const k of FLEX_CHILD_ATTRS)
      if (!deepEqual(child[k] ?? null, childMain[k] ?? null)) cp[k] = childMain[k] ?? null;
    b.setAttrs(pageId, cid, cp, { ignoreTouched: true });
  }
}

/** Clone the main child `cm` (and its subtree) into `parentInst` at `index` (Penpot `add-shape-to-instance`). */
function addShapeToInstance(
  ctx: SyncCtx,
  cm: ShapeRecord,
  index: number,
  mainCC: ComponentContainer,
  parentInst: ShapeRecord,
): void {
  const { b, pageId } = ctx;
  const a = selrectXY(ctx.rootMain);
  const d = selrectXY(ctx.rootInst);
  const order: Uuid[] = [];
  const walk = (id: Uuid) => {
    order.push(id);
    for (const c of childIds(mainCC.objects[id])) walk(c);
  };
  walk(cm.id as Uuid);
  const ids = new Map<Uuid, Uuid>(order.map((id) => [id, randomUUID() as Uuid]));
  const created = new Map<Uuid, ShapeRecord>();
  order.forEach((mid, i) => {
    const src = mainCC.objects[mid]!;
    const n = movedShape(src, d.x - a.x, d.y - a.y) as ShapeRecord;
    n.id = ids.get(mid)!;
    n.shapeRef = mid;
    delete n.touched;
    if (!ctx.initialRoot) n.remoteSynced = true;
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as Uuid[]).map((c) => ids.get(c) ?? c);
    if (i === 0) {
      n.parentId = parentInst.id;
      n.frameId = (parentInst.type === 'frame' ? parentInst.id : parentInst.frameId) as Uuid;
    } else {
      const mp = mainCC.objects[src.parentId as Uuid]!;
      n.parentId = ids.get(mp.id as Uuid)!;
      n.frameId =
        mp.type === 'frame'
          ? ids.get(mp.id as Uuid)!
          : (created.get(n.parentId as Uuid)!.frameId as Uuid);
    }
    created.set(n.id as Uuid, n);
    b.emit({
      type: 'add-obj',
      pageId,
      id: n.id,
      obj: n,
      parentId: n.parentId,
      frameId: n.frameId,
      ...(i === 0 ? { index } : {}),
      ignoreTouched: true,
    });
  });
  const groups = [parentInst, ...parentsOf(b.objects(pageId), parentInst.id as Uuid)].filter(
    (p) => p.type === 'group' || p.type === 'bool',
  );
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups.map((g) => g.id) });
}

function removeShape(ctx: SyncCtx, ci: ShapeRecord): void {
  const { b, pageId } = ctx;
  const objects = b.objects(pageId);
  const groups = parentGroups(objects, ci.id as Uuid);
  const ids = [ci.id as Uuid, ...getChildrenIds(objects, ci.id as Uuid)].reverse();
  for (const id of ids) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups });
}

function syncRec(
  ctx: SyncCtx,
  inst: ShapeRecord,
  main: ShapeRecord,
  mainCC: ComponentContainer,
  isRoot: boolean,
): void {
  const { b, pageId } = ctx;
  resetAttrs(ctx, inst, main);
  void isRoot;
  // Flex children: their layout-item attrs follow the main (Penpot `update-flex-child-copy-attrs`).
  if (hasLayout(main) === 'flex')
    flexChildAttrs(ctx, b.shape(pageId, inst.id as Uuid)!, main, mainCC);
  // touched := nil, remote-synced per Penpot's reset rules
  const cur = b.shape(pageId, inst.id as Uuid)!;
  const ops: ObjOperation[] = [];
  if (touchedOf(cur).length) ops.push({ type: 'set-touched', touched: null });
  const wantRemote = ctx.initialRoot ? null : true;
  if ((cur.remoteSynced ?? null) !== wantRemote)
    ops.push({ type: 'set-remote-synced', remoteSynced: wantRemote });
  b.ops(pageId, inst.id as Uuid, ops);

  // children (compare-children, reset? = true: swap slots never match)
  let ci = [...childIds(b.shape(pageId, inst.id as Uuid))]
    .map((id) => b.shape(pageId, id)!)
    .filter(Boolean);
  let cmList = childIds(main)
    .map((id) => mainCC.objects[id]!)
    .filter(Boolean);
  const mainOrder = [...cmList];
  const recurse = (a: ShapeRecord, m: ShapeRecord) =>
    syncRec(ctx, b.shape(pageId, a.id as Uuid)!, m, mainCC, false);
  for (;;) {
    const a = ci[0];
    const m = cmList[0];
    if (!a && !m) break;
    if (!a) {
      for (const mm of cmList)
        addShapeToInstance(
          ctx,
          mm,
          mainOrder.indexOf(mm),
          mainCC,
          b.shape(pageId, inst.id as Uuid)!,
        );
      break;
    }
    if (!m) {
      for (const aa of ci) removeShape(ctx, aa);
      break;
    }
    if (a.shapeRef === m.id) {
      recurse(a, m);
      ci = ci.slice(1);
      cmList = cmList.slice(1);
      continue;
    }
    const a2 = ci.find((x) => x.shapeRef === m.id);
    const m2 = cmList.find((x) => x.id === a.shapeRef);
    if (!a2) {
      addShapeToInstance(ctx, m, mainOrder.indexOf(m), mainCC, b.shape(pageId, inst.id as Uuid)!);
      cmList = cmList.slice(1);
    } else if (!m2) {
      removeShape(ctx, a);
      ci = ci.slice(1);
    } else {
      recurse(a2, m);
      b.emit({
        type: 'mov-objects',
        pageId,
        parentId: inst.id,
        shapes: [a2.id],
        index: mainOrder.indexOf(m),
        ignoreTouched: true,
        allowAlteringCopies: true,
      });
      ci = ci.filter((x) => x.id !== a2.id);
      cmList = cmList.slice(1);
    }
  }
  if (hasLayout(main) === 'grid') {
    const now = b.shape(pageId, inst.id as Uuid)!;
    const byRef = new Map(childIds(now).map((id) => [b.shape(pageId, id)?.shapeRef as Uuid, id]));
    const cells = (main['layoutGridCells'] ?? {}) as Record<string, Rec>;
    const remapped: Record<string, Rec> = {};
    for (const [k, cell] of Object.entries(cells)) {
      remapped[k] = {
        ...cell,
        shapes: ((cell['shapes'] as Uuid[]) ?? []).map((s) => byRef.get(s) ?? s),
      };
    }
    b.setAttrs(pageId, inst.id as Uuid, { layoutGridCells: remapped }, { ignoreTouched: true });
  }
}

function resetInto(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  depth = 0,
): void {
  const objects = b.objects(pageId);
  const inst = objects[headId];
  if (!inst) throw new ComponentError(`shape ${headId} not found`);
  if (!inCopy(inst) || !isInstanceHead(inst)) {
    throw new ComponentError(`"${String(inst.name)}" is not the root of a component copy`);
  }
  const ref = findRefShape(libs, objects, inst, false);
  if (!ref) {
    throw new ComponentError(
      `the main of "${String(inst.name)}" was not found (component deleted, or its library not passed / not linked)`,
    );
  }
  const slot = getSwapSlot(inst);
  const ctx: SyncCtx = {
    b,
    pageId,
    libs,
    rootInst: inst,
    rootMain: ref.shape,
    initialRoot: inst.componentRoot === true,
  };
  syncRec(ctx, inst, ref.shape, ref.container, true);
  // A swapped head is reset by resetting its parent copy (Penpot `generate-sync-head`).
  if (slot && depth < 8) {
    const parent = b.objects(pageId)[inst.parentId as Uuid];
    const head = parent ? componentShape(b.objects(pageId), parent.id as Uuid) : undefined;
    if (head) resetInto(b, libs, pageId, head.id as Uuid, depth + 1);
  }
}

/**
 * Reset all overrides of a copy (top copy root or nested copy head): every
 * synced attribute takes the main's value, extra children are removed,
 * missing ones re-added, `touched` is cleared. A swapped nested copy is also
 * un-swapped (its parent copy is reset), as Penpot does.
 */
export function planResetOverrides(
  file: ReplicaFile,
  libraries: Libraries,
  copyHeadId: Uuid,
): WritePlan {
  const { pageId } = locateShape(file, copyHeadId);
  const b = new PlanBuilder(file);
  resetInto(b, libraryMap(file, libraries), pageId, copyHeadId);
  if (b.changes.length === 0) b.warn('nothing to reset: the copy has no overrides');
  b.rootIds.push(copyHeadId);
  return b.finish();
}

// ---------------------------------------------------------------------------
// Detach
// ---------------------------------------------------------------------------

const DETACH_ATTRS = [
  'componentId',
  'componentFile',
  'componentRoot',
  'mainInstance',
  'remoteSynced',
  'shapeRef',
  'touched',
];

function detachShapeAttrs(b: PlanBuilder, pageId: Uuid, id: Uuid): void {
  const s = b.shape(pageId, id)!;
  const patch: Rec = {};
  for (const k of DETACH_ATTRS) if (s[k] !== undefined && s[k] !== null) patch[k] = null;
  b.setAttrs(pageId, id, patch);
}

/** Penpot `generate-advance-nesting-level`: nested copy now references one level deeper. */
function advanceNestingLevel(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  objects: Objects,
): void {
  // Refs are resolved on the state before the detach (as Penpot does: its
  // container is not updated while the detach changes are built).
  const swappedHead = (id: Uuid) => {
    const s = objects[id];
    return isInstanceHead(s) && getSwapSlot(s) !== undefined;
  };
  const ids: Uuid[] = [headId];
  const walk = (id: Uuid) => {
    for (const c of childIds(objects[id])) {
      ids.push(c);
      if (!swappedHead(c)) walk(c);
    }
  };
  walk(headId);
  const detached = new Set<Uuid>();
  // Resolve every ref first (on the state before advancing), then write.
  const plans = ids.map((id) => {
    const s = objects[id]!;
    return { id, s, ref: findRefShape(libs, objects, s, true) };
  });
  for (const { id, s, ref } of plans) {
    if (detached.has(id)) continue;
    if (!ref) {
      for (const d of [id, ...getChildrenIds(b.objects(pageId), id)]) {
        detached.add(d);
        detachShapeAttrs(b, pageId, d);
      }
      continue;
    }
    const patch: Rec = {};
    if (ref.shape.shapeRef) patch['shapeRef'] = ref.shape.shapeRef;
    const touched = new Set([...touchedOf(s), ...normalTouched(ref.shape)]);
    const refSlot = getSwapSlot(ref.shape);
    if (refSlot && !getSwapSlot(s) && id !== headId) touched.add(`${SWAP_SLOT_PREFIX}${refSlot}`);
    // Penpot assocs the union (an empty set when there is nothing), so `touched` is always written.
    const t = [...touched];
    const prev = touchedOf(s);
    if (
      s.touched === undefined ||
      s.touched === null ||
      t.length !== prev.length ||
      t.some((g) => !prev.includes(g))
    ) {
      patch['touched'] = t;
    }
    b.setAttrs(pageId, id, patch);
  }
}

function detachRec(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  id: Uuid,
  first: boolean,
  componentRoot: boolean,
  pre: Objects,
): void {
  const s = b.shape(pageId, id)!;
  if (isInstanceHead(s) && !first) {
    if (componentRoot) b.setAttrs(pageId, id, { componentRoot: true });
    const slot = getSwapSlot(s);
    if (slot) {
      b.setAttrs(pageId, id, {
        touched: touchedOf(s).filter((t) => !t.startsWith(SWAP_SLOT_PREFIX)),
      });
    } else {
      advanceNestingLevel(b, libs, pageId, id, pre);
    }
    return;
  }
  const kids = childIds(s);
  detachShapeAttrs(b, pageId, id);
  for (const k of kids) detachRec(b, libs, pageId, k, false, componentRoot, pre);
}

/**
 * Detach a copy: the copy root and its plain children lose every component
 * link (`componentId`, `componentFile`, `componentRoot`, `mainInstance`,
 * `remoteSynced`, `shapeRef`, `touched`). Nested copies stay copies: they
 * become top copies (`componentRoot`) when the detached shape was one, lose
 * their swap slot, and their `shapeRef`s advance one level (they now point
 * where the main they referenced pointed), as Penpot does.
 */
export function planDetach(file: ReplicaFile, libraries: Libraries, copyHeadId: Uuid): WritePlan {
  const { pageId, objects, shape } = locateShape(file, copyHeadId);
  if (!inCopy(shape) || !isInstanceHead(shape)) {
    throw new ComponentError(`"${String(shape.name)}" is not the root of a component copy`);
  }
  if (hasCopyParent(objects, copyHeadId)) {
    throw new ComponentError(
      `"${String(shape.name)}" is nested inside another copy; Penpot only detaches top-level copies (detach the outer copy first, or swap it)`,
    );
  }
  const b = new PlanBuilder(file);
  detachRec(
    b,
    libraryMap(file, libraries),
    pageId,
    copyHeadId,
    true,
    shape.componentRoot === true,
    objects,
  );
  b.rootIds.push(copyHeadId);
  return b.finish();
}
