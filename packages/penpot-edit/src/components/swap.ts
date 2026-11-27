/**
 * Swap a copy for a copy of another component, keeping its id, position,
 * parent slot and layout-item placement. Spec: Penpot
 * `generate-component-swap` / `generate-new-shape-for-swap`
 * (logic/libraries.cljc), the editor's `component-swap` event, and for
 * variant switches `generate-keep-touched` (logic/variants.cljc) with
 * `update-attrs-on-switch` / `switch-text-change-value`. Confirmed in the
 * editor (README "Oracle").
 *
 * Written on the new copy root: the old root's id, `componentId` /
 * `componentFile` of the new component, `shapeRef` → its main root, and,
 * when the copy sits inside a component (main or copy), the swap slot
 * `touched: ['swap-slot-<id>']` where `<id>` is the slot the old copy
 * occupied (Penpot `find-swap-slot`). The layout-item attrs of the old copy
 * are restored, with their touched groups.
 */
import type { ObjOperation } from '@penpot-tools/penpot-model';
import { resolveSyncGroup, textContentDiffType } from '../apply/touched.ts';
import { deepEqual } from '../apply/util.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { movedShape, selrectXY } from './geometry.ts';
import { cloneComponent, SWAP_KEEP_ATTRS } from './instantiate.ts';
import {
  childIds,
  ComponentError,
  componentContainer,
  findRefShape,
  findSwapSlot,
  getComponent,
  getSwapSlot,
  inAnyComponent,
  inCopy,
  isInstanceHead,
  libraryMap,
  locateShape,
  nestingLoop,
  parentsOf,
  penpotChildrenIds,
  subtreePreorder,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';
import { UPDATABLE_ATTRS } from './overrides.ts';

export interface SwapOptions {
  /** File of the new component. Default: the file of the copy's current component. */
  libraryFileId?: Uuid;
  /**
   * Carry the overrides of the old copy over to the new one where the two
   * components agree (variant switch rules). Default false (plain swap).
   */
  keepTouched?: boolean;
}

export function planSwap(
  file: ReplicaFile,
  libraries: Libraries,
  copyHeadId: Uuid,
  newComponentId: Uuid,
  opts: SwapOptions = {},
): WritePlan {
  const b = new PlanBuilder(file);
  swapInto(b, libraryMap(file, libraries), copyHeadId, newComponentId, opts);
  return b.finish();
}

export function swapInto(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  copyHeadId: Uuid,
  newComponentId: Uuid,
  opts: SwapOptions,
): Uuid {
  const { pageId, objects: pre, shape } = locateShape(b.scratch, copyHeadId);
  if (!inCopy(shape) || !isInstanceHead(shape)) {
    throw new ComponentError(`"${String(shape.name)}" is not the root of a component copy`);
  }
  const libId = opts.libraryFileId ?? (shape.componentFile as Uuid);
  const lib = libs.get(libId);
  if (!lib) throw new ComponentError(`library file ${libId} not passed`);
  const comp = getComponent(lib, newComponentId);
  if (!comp) throw new ComponentError(`component ${newComponentId} not found in file ${libId}`);
  const cc = componentContainer(lib, comp);
  const newMainShapes = subtreePreorder(cc.objects, comp.mainInstanceId).map(
    (id) => cc.objects[id]!,
  );
  const parents = [pre[shape.parentId as Uuid], ...parentsOf(pre, shape.parentId as Uuid)].filter(
    (x): x is ShapeRecord => !!x,
  );
  if (nestingLoop(newMainShapes, parents)) {
    throw new ComponentError(
      `swapping "${String(shape.name)}" for "${comp.name}" would nest a component in itself`,
    );
  }

  const before = structuredClone(pre) as Objects;
  const parent = pre[shape.parentId as Uuid]!;
  const index = childIds(parent).indexOf(shape.id as Uuid);
  const keepProps: Rec = {};
  for (const k of SWAP_KEEP_ATTRS) if (shape[k] !== undefined) keepProps[k] = shape[k];
  const insideComp = inAnyComponent(pre, parent);
  const slot = insideComp ? findSwapSlot(libs, pre, shape) : undefined;

  if (opts.keepTouched) {
    const swapped = penpotChildrenIds(pre, shape.id as Uuid).filter((id) => getSwapSlot(pre[id]));
    if (swapped.length) {
      b.warn(
        `"${String(shape.name)}" has ${swapped.length} swapped nested cop${swapped.length === 1 ? 'y' : 'ies'}; they are replaced by the new component's own (keeping swapped children across a switch is not implemented)`,
      );
    }
  }

  // 1. delete the old copy (children first, ignoring touched, then the head)
  const descendants = penpotChildrenIds(pre, shape.id as Uuid).reverse();
  for (const id of descendants) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
  b.emit({ type: 'del-obj', pageId, id: shape.id });
  const groups = parents.filter((p) => p.type === 'group' || p.type === 'bool').map((p) => p.id);
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups });

  // 2. a copy of the new component in its place, with the same id
  const { rootId } = cloneComponent(b, lib, comp, {
    pageId,
    parentId: shape.parentId as Uuid,
    x: Number(shape.x ?? selrectXY(shape).x),
    y: Number(shape.y ?? selrectXY(shape).y),
    id: shape.id as Uuid,
    forceFrameId: shape.frameId as Uuid,
  });
  const created = b.shape(pageId, rootId)!;
  const newTouched = new Set(touchedOf(created));
  if (slot && !getSwapSlot(created)) newTouched.add(`${SWAP_SLOT_PREFIX}${slot}`);
  for (const k of Object.keys(keepProps)) {
    const g = resolveSyncGroup(created.type, k);
    if (g && touchedOf(shape).includes(g)) newTouched.add(g);
  }
  b.setAttrs(pageId, rootId, keepProps, { ignoreTouched: true });
  if (index >= 0 && childIds(b.shape(pageId, parent.id as Uuid)).indexOf(rootId) !== index) {
    b.emit({
      type: 'mov-objects',
      pageId,
      parentId: parent.id,
      shapes: [rootId],
      index,
      ignoreTouched: true,
      allowAlteringCopies: true,
    });
  }
  if (newTouched.size) b.ops(pageId, rootId, [{ type: 'set-touched', touched: [...newTouched] }]);

  if (opts.keepTouched) keepTouched(b, libs, pageId, before, shape, rootId);
  b.rootIds.push(rootId);
  return rootId;
}

// ---------------------------------------------------------------------------
// keep-touched (variant switch)
// ---------------------------------------------------------------------------

const TYPE_CLASS: Record<string, string> = {
  frame: 'container',
  group: 'container',
  rect: 'shape',
  circle: 'shape',
  bool: 'shape',
  path: 'shape',
};

/** Penpot `generate-path` + `add-unique-path`: " name type …-n" up to the base. */
function shapePaths(objects: Objects, baseId: Uuid): Map<Uuid, string> {
  const ids = [baseId, ...penpotChildrenIds(objects, baseId)].reverse();
  const counts = new Map<string, number>();
  const out = new Map<Uuid, string>();
  for (const id of ids) {
    let path = '';
    let cur = objects[id];
    while (cur && cur.id !== baseId) {
      path += ` ${String(cur.name)}${TYPE_CLASS[cur.type] ?? `:${cur.type}`}`;
      cur = objects[cur.parentId as Uuid];
    }
    const n = counts.get(path) ?? 1;
    counts.set(path, n + 1);
    out.set(id, `${path}-${n}`);
  }
  return out;
}

const ALLOWED_SHAPE = new Set([
  'componentId',
  'componentFile',
  'componentRoot',
  'mainInstance',
  'remoteSynced',
  'shapeRef',
  'touched',
  'blocked',
  'collapsed',
  'locked',
  'hidden',
  'maskedGroup',
  'fills',
  'proportion',
  'proportionLock',
  'constraintsH',
  'constraintsV',
  'fixedScroll',
  'r1',
  'r2',
  'r3',
  'r4',
  'rotation',
  'opacity',
  'grids',
  'exports',
  'strokes',
  'blendMode',
  'interactions',
  'shadow',
  'blur',
  'backgroundBlur',
  'growType',
  'appliedTokens',
  'pluginData',
]);
const ALLOWED_GEOM = new Set(['x', 'y', 'width', 'height']);
const ALLOWED_BASE = new Set([
  'id',
  'name',
  'type',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'parentId',
  'frameId',
]);
const ALLOWED_FRAME = new Set([
  'shapes',
  'hideFillOnExport',
  'showContent',
  'hideInViewer',
  'layout',
  'layoutFlexDir',
  'layoutGapType',
  'layoutGap',
  'layoutAlignItems',
  'layoutJustifyContent',
  'layoutAlignContent',
  'layoutWrapType',
  'layoutPaddingType',
  'layoutPadding',
  'layoutGridDir',
  'layoutJustifyItems',
  'layoutGridColumns',
  'layoutGridRows',
]);

/** Penpot `is-allowed-switch-keep-attr?`. */
function allowedSwitchAttr(attr: string, type: string): boolean {
  const generic = ALLOWED_SHAPE.has(attr) || ALLOWED_GEOM.has(attr) || ALLOWED_BASE.has(attr);
  switch (type) {
    case 'group':
      return attr === 'shapes' || generic;
    case 'frame':
      return ALLOWED_FRAME.has(attr) || generic;
    case 'bool':
      return (
        ['shapes', 'boolType', 'content'].includes(attr) ||
        ALLOWED_SHAPE.has(attr) ||
        ALLOWED_BASE.has(attr)
      );
    case 'path':
      return attr === 'content' || ALLOWED_SHAPE.has(attr) || ALLOWED_BASE.has(attr);
    case 'image':
      return attr === 'metadata' || generic;
    case 'svg-raw':
    case 'text':
      return attr === 'content' || generic;
    default:
      return generic;
  }
}

function firstParagraphAttrs(content: unknown): Rec {
  const p = ((
    ((content as Rec)?.['children'] as Rec[] | undefined)?.[0]?.['children'] as Rec[] | undefined
  )?.[0] ?? {}) as Rec;
  const { text: _t, type: _ty, key: _k, children: _c, ...rest } = p;
  return rest;
}

function equalAttrs(item: Rec, attrs: Rec, ignore = true): boolean {
  const { text: _t, type: _ty, key: _k, children, ...own } = item;
  const ok = ignore || Object.keys(own).length === 0 || deepEqual(own, attrs);
  return ok && ((children as Rec[] | undefined) ?? []).every((c) => equalAttrs(c, attrs, false));
}

function copyTextKeys(origin: Rec, destiny: Rec): Rec {
  const out: Rec = {};
  for (const k of Object.keys(destiny)) {
    if (k === 'key') continue;
    if (k === 'children') {
      const o = (origin['children'] as Rec[] | undefined) ?? [];
      const d = (destiny['children'] as Rec[] | undefined) ?? [];
      out[k] = d.slice(0, Math.min(o.length, d.length)).map((x, i) => copyTextKeys(o[i]!, x));
    } else if (k === 'text') out[k] = origin['text'];
    else out[k] = destiny[k];
  }
  return out;
}

function copyAttrsKeys(content: Rec, attrs: Rec): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(content)) {
    out[k] =
      k === 'children'
        ? (v as Rec[]).map((c) => copyAttrsKeys(c, attrs))
        : k in attrs
          ? attrs[k]
          : v;
  }
  return out;
}

/** Penpot `switch-text-change-value`. */
function switchTextValue(prev: Rec, current: Rec, ref: Rec, touched: string[]): Rec {
  const diff = textContentDiffType(ref, current);
  const canKeepText = !diff.has('text-content-text');
  const canKeepAttr = !diff.has('text-content-attribute');
  const curAttrs = firstParagraphAttrs(current);
  const prevAttrs = firstParagraphAttrs(prev);
  const refAttrs = firstParagraphAttrs(ref);
  const curUnif = equalAttrs(current, curAttrs);
  const prevUnif = equalAttrs(prev, prevAttrs);
  const refUnif = equalAttrs(ref, refAttrs);
  if (diff.has('text-content-structure')) {
    return curUnif && refUnif && prevUnif && deepEqual(refAttrs, curAttrs)
      ? copyAttrsKeys(current, prevAttrs)
      : current;
  }
  if (canKeepText && canKeepAttr) return prev;
  if (!canKeepText && !canKeepAttr) return current;
  if (touched.includes('text-content-structure') && curUnif && prevUnif) {
    return canKeepText ? copyAttrsKeys(prev, curAttrs) : copyAttrsKeys(current, prevAttrs);
  }
  if (touched.includes('text-content-structure')) return current;
  if (touched.includes('text-content-text') && canKeepText) return copyTextKeys(prev, current);
  if (touched.includes('text-content-attribute') && canKeepAttr) return copyTextKeys(current, prev);
  return current;
}

function equalGeometry(shape: Rec, origin: Rec, attr: string): boolean {
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  if (attr === 'selrect') {
    const a = shape['selrect'] as Rec | undefined;
    const o = origin['selrect'] as Rec | undefined;
    return (
      !!a &&
      !!o &&
      close(a['width'] as number, o['width'] as number) &&
      close(a['height'] as number, o['height'] as number)
    );
  }
  if (attr === 'points') {
    const norm = (pts: unknown) => {
      const l = (pts as Array<{ x: number; y: number }> | undefined) ?? [];
      return l.map((p) => ({ x: p.x - l[0]!.x, y: p.y - l[0]!.y }));
    };
    const a = norm(shape['points']);
    const o = norm(origin['points']);
    return a.length === o.length && a.every((p, i) => close(p.x, o[i]!.x) && close(p.y, o[i]!.y));
  }
  return false;
}

/** Penpot `update-attrs-on-switch` for one related pair. */
function updateAttrsOnSwitch(
  b: PlanBuilder,
  pageId: Uuid,
  current: ShapeRecord,
  previousRaw: ShapeRecord,
  currentRoot: ShapeRecord,
  prevRoot: ShapeRecord,
  originRef: ShapeRecord,
): void {
  const pr = selrectXY(prevRoot);
  const cr = selrectXY(currentRoot);
  const previous = movedShape(previousRaw, cr.x - pr.x, cr.y - pr.y) as Rec;
  const cur = current as Rec;
  const ref = originRef as Rec;
  const touched = touchedOf(previousRaw);
  const textAuto =
    current.type === 'text' && ['auto-height', 'auto-width'].includes(String(cur['growType']));
  const ops: ObjOperation[] = [];
  const updated = new Set<string>();
  for (const attr of UPDATABLE_ATTRS) {
    const group = resolveSyncGroup(previousRaw.type, attr);
    let skip =
      (textAuto && ['points', 'selrect', 'width', 'height', 'positionData'].includes(attr)) ||
      !allowedSwitchAttr(attr, current.type) ||
      deepEqual(previous[attr] ?? null, cur[attr] ?? null) ||
      equalGeometry(previous, ref, attr) ||
      !group ||
      !touched.includes(group) ||
      (!['points', 'selrect', 'content'].includes(attr) &&
        !deepEqual(ref[attr] ?? null, cur[attr] ?? null)) ||
      (attr === 'content' && previousRaw.type !== current.type);
    const textChange =
      !skip && current.type === 'text' && previousRaw.type === 'text' && attr === 'content';
    const pathChange = current.type === 'path' && ['points', 'selrect', 'content'].includes(attr);
    if (!skip && ['selrect', 'points'].includes(attr) && !pathChange) {
      const fix =
        previous['layoutItemHSizing'] === 'fix' || previous['layoutItemVSizing'] === 'fix';
      if (!fix && (ref['width'] !== cur['width'] || ref['height'] !== cur['height'])) skip = true;
    }
    if (skip) continue;
    let val: unknown;
    if (textChange)
      val = switchTextValue(
        previous['content'] as Rec,
        cur['content'] as Rec,
        ref['content'] as Rec,
        touched,
      );
    else if (pathChange) {
      b.warn(
        `path override on "${String(current.name)}" not carried over the switch (not implemented)`,
      );
      continue;
    } else if (['selrect', 'points'].includes(attr)) {
      const ps = previous['selrect'] as Rec;
      const cs = cur['selrect'] as Rec;
      const x = cs['x'] as number;
      const y = cs['y'] as number;
      const w = ps['width'] as number;
      const h = ps['height'] as number;
      const sr = { ...cs, width: w, height: h, x, y, x1: x, y1: y, x2: x + w, y2: y + h };
      val =
        attr === 'selrect'
          ? sr
          : [
              { x, y },
              { x: x + w, y },
              { x: x + w, y: y + h },
              { x, y: y + h },
            ];
      if (
        attr === 'points' &&
        cur['transform'] &&
        !deepEqual(cur['transform'], { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      ) {
        b.warn(`rotated "${String(current.name)}": size override points approximated`);
      }
    } else val = previous[attr];
    if (deepEqual(val ?? null, cur[attr] ?? null)) continue;
    if (textChange) ops.push({ type: 'set', attr: 'positionData', val: null, ignoreTouched: true });
    if (attr === 'rotation') {
      ops.push({
        type: 'set',
        attr: 'transform',
        val: previous['transform'] ?? null,
        ignoreTouched: true,
      });
      ops.push({
        type: 'set',
        attr: 'transformInverse',
        val: previous['transformInverse'] ?? null,
        ignoreTouched: true,
      });
    }
    ops.push({ type: 'set', attr, val: structuredClone(val ?? null), ignoreTouched: true });
    updated.add(attr);
  }
  if (ops.length === 0) return;
  const groups = new Set(
    [...updated].map((a) => resolveSyncGroup(previousRaw.type, a)).filter((g): g is string => !!g),
  );
  const newTouched = new Set([...touchedOf(current), ...groups]);
  if (groups.has('content-group')) {
    for (const t of ['text-content-text', 'text-content-attribute', 'text-content-structure']) {
      if (touched.includes(t)) newTouched.add(t);
    }
  }
  b.ops(pageId, current.id as Uuid, [{ type: 'set-touched', touched: [...newTouched] }, ...ops]);
  const parents = parentsOf(b.objects(pageId), current.id as Uuid).filter(
    (p) => p.type === 'group' || p.type === 'bool',
  );
  if (parents.length) b.emit({ type: 'reg-objects', pageId, shapes: parents.map((p) => p.id) });
  if (updated.size && !deepEqual(previousRaw['appliedTokens'] ?? {}, cur['appliedTokens'] ?? {})) {
    b.warn(`applied tokens of "${String(current.name)}" not carried over the switch`);
  }
}

/** Penpot `generate-keep-touched` (without swapped children: see warning in swapInto). */
function keepTouched(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  before: Objects,
  original: ShapeRecord,
  newRootId: Uuid,
): void {
  const origBase = findRemoteRoot(libs, before, original);
  if (!origBase) {
    b.warn('overrides not carried over: the main of the original copy was not found');
    return;
  }
  const origTree = [original.id as Uuid, ...penpotChildrenIds(before, original.id as Uuid)].map(
    (id) => before[id]!,
  );
  const touchedShapes = origTree.filter((s) =>
    touchedOf(s).some((t) => !t.startsWith(SWAP_SLOT_PREFIX)),
  );
  if (!touchedShapes.length) return;
  const newObjects = b.objects(pageId);
  const newPaths = shapePaths(newObjects, newRootId);
  const byPath = new Map<string, Uuid>();
  for (const [id, p] of newPaths) byPath.set(p, id);
  const refPaths = shapePaths(origBase.objects, origBase.root.id as Uuid);
  for (const s of touchedShapes) {
    const ref = refChildOf(libs, before, s, origBase.root.id as Uuid);
    if (!ref) continue;
    const path = refPaths.get(ref.id as Uuid);
    const relatedId = path ? byPath.get(path) : undefined;
    if (!relatedId) continue;
    const current = b.shape(pageId, relatedId)!;
    updateAttrsOnSwitch(b, pageId, current, s, b.shape(pageId, newRootId)!, original, ref);
  }
}

/** Follow shapeRefs until the ref is inside `baseId`'s tree (Penpot `find-shape-ref-child-of`). */
function refChildOf(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  baseId: Uuid,
): ShapeRecord | undefined {
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
    if (!ref) return undefined;
    const objs = ref.container.objects;
    if (
      ref.shape.id === baseId ||
      parentsOf(objs, ref.shape.id as Uuid).some((p) => p.id === baseId)
    )
      return ref.shape;
    cur = { objects: objs, shape: ref.shape };
  }
  return undefined;
}

/** Penpot `find-remote-shape` for a copy root: the main at the end of the shapeRef chain. */
function findRemoteRoot(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
): { root: ShapeRecord; objects: Objects } | undefined {
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
    if (!ref) return undefined;
    if (!ref.shape.shapeRef) return { root: ref.shape, objects: ref.container.objects };
    cur = { objects: ref.container.objects, shape: ref.shape };
  }
  return undefined;
}

export type { ComponentRecord };
