/**
 * Instantiate a component: clone its main tree with new ids into a page,
 * linking every new shape to the shape it copies. Spec: Penpot
 * `make-component-instance` (types/container.cljc) and
 * `generate-instantiate-component` (logic/libraries.cljc), confirmed against
 * the editor (see README "Oracle").
 *
 * Attributes written on the copy (all checked against what the editor writes):
 *   - root: `componentId`, `componentFile` (the library's file id),
 *     `componentRoot: true` (absent when the copy lands inside another
 *     component), `shapeRef` → main root, the main root's name;
 *   - every shape: `shapeRef` → the shape it copies in the *near* main (a
 *     nested copy references the nested copy inside the main, not the nested
 *     component's own main), no `touched`, no `mainInstance`, no
 *     `variantId` / `variantName`;
 *   - nested heads keep `componentId` / `componentFile` of their component;
 *   - geometry moved by (x, y) − main root position (selrect, points, x/y,
 *     path content, text position data);
 *   - the root drops the "swap keep" attrs (layout-item sizing/margins/
 *     absolute/z-index/align-self, interactions), keeping `auto` sizing of a
 *     layout container, as Penpot does.
 */
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { randomUUID } from 'node:crypto';
import { noteStoredShapeAttrs } from '@penpot-tools/penpot-model';
import { withCopyTokens } from '../tokens/resync.ts';
import { PlanBuilder } from './builder.ts';
import { movedShape, selrectXY } from './geometry.ts';
import {
  childIds,
  ComponentError,
  componentContainer,
  frameIdFor,
  getComponent,
  hasCopyParent,
  hasLayout,
  inAnyComponent,
  inCopy,
  isFrame,
  isVariantContainer,
  libraryMap,
  ROOT_ID,
  subtreePreorder,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';

/** Attrs a copy root never inherits from its main (Penpot `swap-keep-attrs`). */
export const SWAP_KEEP_ATTRS = [
  'layoutItemMargin',
  'layoutItemMarginType',
  'layoutItemHSizing',
  'layoutItemVSizing',
  'layoutItemMaxH',
  'layoutItemMinH',
  'layoutItemMaxW',
  'layoutItemMinW',
  'layoutItemAbsolute',
  'layoutItemZIndex',
  'layoutItemAlignSelf',
  'interactions',
] as const;

export interface InstantiateOptions {
  pageId: Uuid;
  /** Parent board/group. Default: the page root. */
  parentId?: Uuid;
  /** Top-left of the copy. Default: to the right of the page's content. */
  x?: number;
  y?: number;
  /**
   * Position among the parent's children. In a flex parent it is the visual
   * position (0 = leftmost / topmost item); elsewhere the layer index
   * (higher = on top). Default: visually last in a flex parent, on top
   * elsewhere.
   */
  index?: number;
  /**
   * Right above this sibling in the layers panel; `below`, right under it.
   * In a flex parent they are visual: right before / right after it.
   */
  above?: Uuid;
  below?: Uuid;
  /** Id for the copy root (default: a new one). */
  id?: Uuid;
}

/**
 * Index in `parent.shapes` (Penpot `insert-at-index` semantics) for a new
 * child. Penpot lays a flex row/column out from the last of `shapes` to the
 * first (left→right / top→bottom; the layers panel order), and
 * `row-reverse`/`column-reverse` in `shapes` order (checked with the
 * editor). Visual positions are converted here.
 */
export function insertionIndex(
  parent: ShapeRecord,
  place: { index?: number; above?: Uuid; below?: Uuid },
): number | undefined {
  const shapes = childIds(parent);
  const n = shapes.length;
  const flex = hasLayout(parent) === 'flex';
  const reversed = String(parent['layoutFlexDir'] ?? '').endsWith('-reverse');
  // negative counts from the end (-1 = last), as in `edit`
  const at = (i: number) => (i < 0 ? n + 1 + i : i);
  const sib = place.above ?? place.below;
  if (sib !== undefined && !shapes.includes(sib)) {
    throw new ComponentError(`${sib} is not a child of "${String(parent.name)}"`);
  }
  if (!flex || reversed) {
    // layer order (= flow order for the reversed directions)
    if (place.above !== undefined) {
      const i = shapes.indexOf(place.above);
      return flex ? i : i + 1;
    }
    if (place.below !== undefined) {
      const i = shapes.indexOf(place.below);
      return flex ? i + 1 : i;
    }
    if (place.index !== undefined) return Math.max(0, Math.min(at(place.index), n));
    return flex ? n : undefined;
  }
  // flex row/column: flow order is `shapes` reversed
  const flow = [...shapes].reverse();
  let v: number;
  if (place.above !== undefined) v = flow.indexOf(place.above);
  else if (place.below !== undefined) v = flow.indexOf(place.below) + 1;
  else if (place.index !== undefined) v = Math.max(0, Math.min(at(place.index), n));
  else v = n; // a new item goes last in the flow
  return n - v;
}

export interface CloneResult {
  rootId: Uuid;
  /** main shape id → new copy shape id */
  ids: Map<Uuid, Uuid>;
}

/** Penpot `remove-swap-keep-attrs` on the main root before it is cloned. */
function withoutSwapKeepAttrs(shape: ShapeRecord): ShapeRecord {
  const out = { ...shape } as Rec;
  const layout = hasLayout(shape) !== undefined;
  const hAuto = layout && shape['layoutItemHSizing'] === 'auto';
  const vAuto = layout && shape['layoutItemVSizing'] === 'auto';
  for (const k of SWAP_KEEP_ATTRS) delete out[k];
  if (hAuto) out['layoutItemHSizing'] = 'auto';
  if (vAuto) out['layoutItemVSizing'] = 'auto';
  return out as ShapeRecord;
}

function remapGridCells(shape: ShapeRecord, ids: Map<Uuid, Uuid>): void {
  const cells = shape['layoutGridCells'] as Record<string, Rec> | undefined;
  if (!cells || typeof cells !== 'object') return;
  const out: Record<string, Rec> = {};
  for (const [k, cell] of Object.entries(cells)) {
    const shapes = (cell['shapes'] as Uuid[] | undefined) ?? [];
    out[k] = { ...cell, shapes: shapes.map((s) => ids.get(s) ?? s) };
  }
  shape['layoutGridCells'] = out;
}

/** Default placement: right of everything on the page, top-aligned. */
export function freeSpotRightOf(objects: Objects): { x: number; y: number } {
  let maxx = -Infinity;
  let miny = Infinity;
  for (const id of childIds(objects[ROOT_ID])) {
    const s = objects[id];
    const sr = s?.selrect as unknown as { x: number; y: number; x2: number } | undefined;
    if (!sr) continue;
    maxx = Math.max(maxx, sr.x2);
    miny = Math.min(miny, sr.y);
  }
  return Number.isFinite(maxx) ? { x: maxx + 100, y: miny } : { x: 0, y: 0 };
}

/**
 * Clone `component` (from `library`) into `b.scratch`, emitting add-obj
 * changes. Shared by instantiate, swap and reset (re-adding missing children).
 */
export function cloneComponent(
  b: PlanBuilder,
  library: ReplicaFile,
  component: ComponentRecord,
  opts: InstantiateOptions & {
    forceFrameId?: Uuid;
    /** Raw `add-obj` index, bypassing the visual placement (`'append'`: none). */
    layerIndex?: number | 'append';
    /** The caller places the copy in its grid cell (swap): no grid warning here. */
    gridCellByCaller?: boolean;
  },
): CloneResult {
  // the copy keeps the undeclared attributes the main's shapes carry (old
  // libraries), as the editor's does
  noteStoredShapeAttrs(library.data);
  const cc = componentContainer(library, component);
  const mainRoot = cc.root;
  if (!mainRoot) {
    throw new ComponentError(`component "${component.name}" has no main instance shape`);
  }
  const objects = b.objects(opts.pageId);
  if (!objects[ROOT_ID]) throw new ComponentError(`page ${opts.pageId} not found`);

  // `above` / `below` without a parent: the sibling's parent.
  const sib = opts.above ?? opts.below;
  if (opts.parentId === undefined && sib !== undefined && !objects[sib])
    throw new ComponentError(`sibling ${sib} not found on page ${opts.pageId}`);
  let parentId = opts.parentId ?? (sib ? (objects[sib]!.parentId as Uuid) : undefined) ?? ROOT_ID;
  let parent = objects[parentId];
  if (!parent) throw new ComponentError(`parent ${parentId} not found on page ${opts.pageId}`);
  // A variant copy cannot live in a variant container (only mains do).
  if (component.variantId && isVariantContainer(parent)) {
    parentId = (parent.parentId as Uuid) ?? ROOT_ID;
    parent = objects[parentId]!;
    b.warn('a variant copy cannot be placed in a variant container: placed in its parent');
  }
  const frameId = opts.forceFrameId ?? frameIdFor(objects, parentId);
  const insideComponent =
    inAnyComponent(objects, parent) ||
    (frameId !== ROOT_ID && inAnyComponent(objects, objects[frameId]));

  const origin = selrectXY(mainRoot);
  const spot = opts.x === undefined || opts.y === undefined ? freeSpotRightOf(objects) : null;
  const x = opts.x ?? spot!.x;
  const y = opts.y ?? spot!.y;
  const dx = x - origin.x;
  const dy = y - origin.y;

  const order = subtreePreorder(cc.objects, mainRoot.id as Uuid);
  const ids = new Map<Uuid, Uuid>();
  for (const id of order)
    ids.set(id, id === mainRoot.id && opts.id ? opts.id : (randomUUID() as Uuid));

  const created: ShapeRecord[] = [];
  for (const mid of order) {
    const src = mid === mainRoot.id ? withoutSwapKeepAttrs(cc.objects[mid]!) : cc.objects[mid]!;
    const n = movedShape(src, dx, dy) as ShapeRecord & Rec;
    const isRoot = mid === mainRoot.id;
    n.id = ids.get(mid)!;
    for (const k of ['touched', 'variantId', 'variantName', 'mainInstance', 'remoteSynced'])
      delete n[k];
    n.shapeRef = mid;
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as Uuid[]).map((c) => ids.get(c) ?? c);
    if (isRoot) {
      n.parentId = parentId;
      n.frameId = frameId;
      n.componentId = component.id;
      n.componentFile = library.id;
      if (insideComponent) delete n.componentRoot;
      else n.componentRoot = true;
    } else {
      const mainParent = cc.objects[src.parentId as Uuid]!;
      n.parentId = ids.get(mainParent.id as Uuid)!;
      n.frameId = isFrame(mainParent)
        ? ids.get(mainParent.id as Uuid)!
        : (created.find((c) => c.id === n.parentId)!.frameId as Uuid);
      delete n.componentRoot;
    }
    if (n['layoutGridCells']) remapGridCells(n, ids);
    created.push(n);
  }

  const index =
    opts.layerIndex === 'append' ? undefined : (opts.layerIndex ?? insertionIndex(parent, opts));
  const [root, ...rest] = created;
  b.emit({
    type: 'add-obj',
    pageId: opts.pageId,
    id: root!.id,
    obj: root,
    parentId: root!.parentId,
    frameId: root!.frameId,
    ...(index !== undefined ? { index } : {}),
    ignoreTouched: true,
  });
  for (const s of rest) {
    b.emit({
      type: 'add-obj',
      pageId: opts.pageId,
      id: s.id,
      obj: s,
      parentId: s.parentId,
      frameId: s.frameId,
      ignoreTouched: true,
    });
  }

  if (hasLayout(parent) === 'grid' && !opts.gridCellByCaller) {
    b.warn(
      `parent "${String(parent.name)}" is a grid layout: the copy was not assigned to a grid cell (Penpot assigns cells in the editor)`,
    );
  }
  return { rootId: root!.id as Uuid, ids };
}

/**
 * Plan a new copy of component `componentId`. `libraryFile` is the file the
 * component lives in (`null` or the same file for a local component); for a
 * shared library, fetch it with `PenpotClient.getFile` (its id is among
 * `getFileLibraries(file.id)`).
 */
export function planInstantiate(
  file: ReplicaFile,
  libraryFile: ReplicaFile | null,
  componentId: Uuid,
  opts: InstantiateOptions,
): WritePlan & { copyId: Uuid } {
  const library = libraryFile ?? file;
  const component = getComponent(library, componentId);
  if (!component) {
    const deleted = getComponent(library, componentId, true);
    throw new ComponentError(
      deleted
        ? `component "${deleted.name}" is deleted; restore it before instantiating`
        : `component ${componentId} not found in file ${library.id}`,
    );
  }
  const b = new PlanBuilder(file);
  const into = b.shape(
    opts.pageId,
    (opts.parentId ??
      b.shape(opts.pageId, (opts.above ?? opts.below) as Uuid)?.parentId ??
      ROOT_ID) as Uuid,
  );
  if (into && (inCopy(into) || hasCopyParent(b.objects(opts.pageId), into.id as Uuid)))
    throw new ComponentError(
      `"${String(into.name)}" ${into.id} is inside a component copy: its structure cannot change (place the copy in the main, or detach the copy first)`,
    );
  const { rootId } = cloneComponent(b, library, component, opts);
  b.rootIds.push(rootId);
  // the editor re-resolves the new copy's tokens against this file
  return { ...withCopyTokens(file, b.finish(), [rootId]), copyId: rootId };
}

export { libraryMap, type Libraries };
