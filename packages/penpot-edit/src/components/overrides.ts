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
import { resizeShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { deepEqual } from '../apply/util.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { resetInto } from './sync.ts';
import { movedShape, selrectXY } from './geometry.ts';
import {
  childIds,
  ComponentError,
  findRefShape,
  getChildrenIds,
  getSwapSlot,
  hasCopyParent,
  inCopy,
  isInstanceHead,
  isMainInstance,
  libraryMap,
  locateShape,
  normalTouched,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type Libraries,
  type Objects,
  type Rec,
} from './model.ts';

export { UPDATABLE_ATTRS, attrEqual } from './sync.ts';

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
// Reset overrides (the sync algorithm with `reset`, see sync.ts)
// ---------------------------------------------------------------------------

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
