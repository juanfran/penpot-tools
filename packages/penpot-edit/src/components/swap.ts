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
 *
 * With `keepTouched` (every variant switch; the editor's plugin API swap)
 * the overrides of the old copy are carried to the layers of the new one
 * that correspond (same main name and parent path): attrs where both
 * components agree, their applied tokens, and swapped nested copies (moved
 * over, Penpot `keep-swapped-item`). The plan's diff notes what was kept
 * on the copy; what could not be kept is in `warnings`.
 */
import type { ObjOperation } from '@penpot-tools/penpot-model';
import {
  dropsTypography,
  hasTypography,
  mergeOverrides,
  overrideGroups,
  TEXT_GROUP,
  textOverrides,
  TOKEN_TEXT_GROUPS,
  tokenStyles,
  TYPOGRAPHY_GROUP,
  TYPOGRAPHY_UNITS,
} from '../apply/text-overrides.ts';
import { resolveSyncGroup, syncAttrs, textContentDiffType } from '../apply/touched.ts';
import { deepEqual } from '../apply/util.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { movedShape, resizeWithConstraints, selrectXY } from './geometry.ts';
import { cloneComponent, SWAP_KEEP_ATTRS } from './instantiate.ts';
import { withCopyTokens } from '../tokens/resync.ts';
import { recolorVectorsInto, VECTOR_TYPES, type Recolor } from './overrides.ts';
import {
  childIds,
  ComponentError,
  componentContainer,
  componentFullName,
  findContentRef,
  findRefShape,
  findSwapSlot,
  getChildrenIds,
  getComponent,
  getSwapSlot,
  hasLayout,
  hasSwapGroup,
  headShape,
  inAnyComponent,
  inCopy,
  isInstanceHead,
  isSwapMark,
  isSwapped,
  libraryMap,
  locateShape,
  nestingLoop,
  parentsOf,
  penpotChildrenIds,
  ROOT_ID,
  subtreePreorder,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';
import { CONSTRAINT_ATTRS, takeConstraints, takePosition } from './swap-position.ts';
import { tokenAttrsOf, updatableAttrs } from './sync.ts';
import { copyAttrsKeys, copyTextKeys, equalAttrs, firstParagraphAttrs } from './text.ts';

export interface SwapOptions {
  /** File of the new component. Default: the file of the copy's current component. */
  libraryFileId?: Uuid;
  /**
   * Carry the overrides of the old copy over to the new one where the two
   * components agree (variant switch rules: text, fills/strokes and their
   * tokens, visibility, swapped nested copies…). Default false (plain swap,
   * like the editor's swap panel).
   */
  keepTouched?: boolean;
  /**
   * The caller recolours the new copy's vector layers itself in the same
   * write (an explicit `color` override): with `keepTouched`, their fills and
   * strokes are neither carried over nor warned about.
   */
  recolored?: boolean;
}

export function planSwap(
  file: ReplicaFile,
  libraries: Libraries,
  copyHeadId: Uuid,
  newComponentId: Uuid,
  opts: SwapOptions = {},
): WritePlan {
  const b = new PlanBuilder(file);
  const rootId = swapInto(b, libraryMap(file, libraries), copyHeadId, newComponentId, opts);
  // the editor re-resolves the swapped-in copy's tokens against this file
  return withCopyTokens(file, b.finish(), [rootId]);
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
  const oldName = String(shape.name);
  const parent = pre[shape.parentId as Uuid]!;
  const index = childIds(parent).indexOf(shape.id as Uuid);
  const keepProps: Rec = {};
  for (const k of SWAP_KEEP_ATTRS) if (shape[k] !== undefined) keepProps[k] = shape[k];
  // 2.21 `get-kept-values`; with `keepTouched` they go with the other overrides
  if (b.v221 && !opts.keepTouched && touchedOf(shape).includes('constraints-group'))
    for (const k of CONSTRAINT_ATTRS) keepProps[k] = shape[k] ?? null;
  const insideComp = inAnyComponent(pre, parent);
  const cellBefore = gridCellOf(parent, shape.id as Uuid);
  const slot = insideComp && !b.v221 ? findSwapSlot(libs, pre, shape) : undefined;
  // 2.21: only inside a copy is a nested copy swapped; in a main it is a plain one
  const position = b.v221 && inCopy(parent) ? findRefShape(libs, pre, shape) : undefined;

  // Keep-touched (variant switch): what to carry over, read before anything
  // changes; swapped nested copies are moved out of the old copy first so
  // they survive its deletion (Penpot `move-to-root-first`, which puts them
  // at index 0: appended here, so a copy sitting at the root keeps its index).
  const keep = opts.keepTouched ? collectTouched(b, libs, before, shape) : undefined;
  const where = layerPath(before, shape);
  for (const s of keep?.swapped ?? []) {
    b.emit({
      type: 'mov-objects',
      pageId,
      parentId: ROOT_ID,
      shapes: [s.id],
      allowAlteringCopies: true,
    });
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
    // Penpot appends the new copy, then moves it to the old index (checked
    // with the editor, also in flex rows): same id, same place in the flow.
    layerIndex: 'append',
    gridCellByCaller: true,
  });
  const created = b.shape(pageId, rootId)!;
  const newTouched = new Set(touchedOf(created));
  if (slot && !getSwapSlot(created)) newTouched.add(`${SWAP_SLOT_PREFIX}${slot}`);
  for (const k of Object.keys(keepProps)) {
    const g = resolveSyncGroup(created.type, k, syncAttrs(b.v221));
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
  if (b.v221 && inCopy(parent))
    takePosition(b, libs, pageId, rootId, shape.shapeRef as Uuid, position);
  gridPlacement(b, pageId, parent.id as Uuid, rootId, cellBefore);

  // Deliberate difference (keepTouched only): a copy resized from its main
  // keeps its size when the new main has the old main's size (an 18 px icon
  // stays 18 px), its children following their constraints. Penpot's swap
  // gives the new main's size; its switch sets the size without moving the
  // children.
  const size = keep ? sizeToKeep(keep, shape, cc.objects[comp.mainInstanceId]) : undefined;
  if (size) resizeWithConstraints(b, pageId, rootId, size.width, size.height);

  if (keep)
    keepTouched(b, libs, pageId, before, shape, rootId, keep, comp, {
      ...(size ? { size } : {}),
      where,
      recolored: opts.recolored === true,
    });
  // after the overrides it carries: constraints of its own stay
  if (position) takeConstraints(b, pageId, rootId, position.shape);
  // Penpot names the new copy after its main (the layer name is not a swap
  // keep-attr): say so, selectors by the old name stop matching.
  const newName = String(b.shape(pageId, rootId)?.name ?? '');
  if (newName !== oldName)
    b.note(pageId, rootId, `renamed "${oldName}" → "${newName}" (as Penpot)`);
  b.rootIds.push(rootId);
  return rootId;
}

type GridCell = Rec & { id: string; row?: number; column?: number; shapes?: string[] };

function gridCellOf(grid: ShapeRecord | undefined, id: Uuid): GridCell | undefined {
  if (hasLayout(grid) !== 'grid') return undefined;
  const cells = (grid!['layoutGridCells'] ?? {}) as Record<string, GridCell>;
  return Object.values(cells).find((c) => (c.shapes ?? []).includes(id));
}

/**
 * Penpot's swap in a grid puts the new copy in the old one's cell (its
 * `target-cell`). The new copy keeps the old id, so the cell still holds it:
 * said only when the placement needs attention (no cell, or another one).
 */
function gridPlacement(
  b: PlanBuilder,
  pageId: Uuid,
  gridId: Uuid,
  rootId: Uuid,
  before: GridCell | undefined,
): void {
  const grid = b.shape(pageId, gridId);
  if (hasLayout(grid) !== 'grid' || b.shape(pageId, rootId)?.['layoutItemAbsolute'] === true)
    return;
  const now = gridCellOf(grid, rootId);
  const name = `"${String(b.shape(pageId, rootId)?.name ?? rootId)}"`;
  const where = (c: GridCell) => `row ${String(c.row ?? '?')}, column ${String(c.column ?? '?')}`;
  if (!now) {
    b.warn(
      `${name} is in no cell of grid "${String(grid!.name)}"${before ? '' : ' (nor was the copy it replaced)'}: Penpot assigns one the next time the grid is laid out in the editor`,
    );
  } else if (before && before.id !== now.id) {
    b.warn(
      `${name} moved from grid cell ${where(before)} to ${where(now)} of "${String(grid!.name)}"`,
    );
  }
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

/**
 * Penpot `switch-text-change-value`, plus one deliberate difference: when
 * Penpot keeps nothing (the two mains differ in their text, usually also in
 * their styles: "Primary" in white, "Ghost" in teal) but the copy changed the
 * letters itself (`ownText`: not the old main's own label, which the new
 * variant replaces), the letters are kept with the new main's styles
 * (`restyled`). Only the copy's own style overrides are then lost
 * (`lostStyle`).
 */
function switchTextValue(
  prev: Rec,
  current: Rec,
  ref: Rec,
  touched: string[],
  ownText: boolean,
): { value: Rec; restyled?: boolean; lostStyle?: boolean } {
  const value = penpotSwitchText(prev, current, ref, touched);
  if (value !== current || !ownText || !touched.includes('text-content-text')) return { value };
  const lostStyle = touched.includes('text-content-attribute');
  if (!textContentDiffType(prev, current).has('text-content-structure'))
    return { value: copyTextKeys(prev, current), restyled: true, lostStyle };
  const curAttrs = firstParagraphAttrs(current);
  if (equalAttrs(current, curAttrs))
    return { value: copyAttrsKeys(prev, curAttrs), restyled: true, lostStyle };
  return { value };
}

/**
 * `switchTextValue` in the 2.21 format (Penpot `carried-text-overrides`): each
 * text group the copy overrides is kept where the two mains agree on it, the
 * copy's own letters always (the same deliberate difference). `groups`: what
 * the new copy then overrides.
 */
function switchTextOverrides(
  prev: Rec,
  current: Rec,
  ref: Rec,
  touched: string[],
  ownTouched: Iterable<string>,
): { value: Rec; groups: Set<string>; restyled: boolean; lostStyle: boolean } {
  const own = textOverrides(ownTouched);
  const mains = overrideGroups(ref, current, 'before');
  const differs = overrideGroups(prev, current, 'before');
  const agreed = [...textOverrides(touched)].filter((g) => !mains.has(g));
  const carried = new Set(agreed.filter((g) => differs.has(g)));
  if (carried.has(TYPOGRAPHY_GROUP))
    for (const g of agreed) if (TYPOGRAPHY_UNITS.includes(g)) carried.add(g);
  const lostStyle = [...own].some((g) => g !== TEXT_GROUP && differs.has(g) && !carried.has(g));
  const keepLetters = own.has(TEXT_GROUP) && differs.has(TEXT_GROUP) && !carried.has(TEXT_GROUP);
  const restyled = keepLetters && carried.size === 0;
  if (keepLetters) carried.add(TEXT_GROUP);
  const value = mergeOverrides(prev, current, carried);
  const groups = overrideGroups(current, value);
  if (dropsTypography(carried)) groups.delete(TYPOGRAPHY_GROUP);
  if (groups.has(TYPOGRAPHY_GROUP) && hasTypography(value))
    for (const g of TYPOGRAPHY_UNITS) groups.add(g);
  return { value, groups, restyled, lostStyle };
}

function penpotSwitchText(prev: Rec, current: Rec, ref: Rec, touched: string[]): Rec {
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

/** Attrs derived from others (never reported on their own). */
const DERIVED = new Set([
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'positionData',
  'type',
]);

function closeValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-3;
  return deepEqual(a ?? null, b ?? null);
}

/** What one related pair kept and lost (for the diff note and the warnings). */
interface PairResult {
  kept: string[];
  lost: string[];
}

/**
 * Penpot `update-attrs-on-switch` for one related pair, with its
 * `generate-update-tokens` for the updated attrs. `touched` is the previous
 * shape's touched set plus its ref chain's (Penpot
 * `add-touched-from-ref-chain`).
 *
 * Deliberate difference: a token the copy applied itself (`filter.own`) on
 * an attr whose value is already the same on both sides (a stroke token
 * that resolves to the new main's colour) is carried too, with its group
 * touched; Penpot only copies the tokens of the attrs it rewrites, and
 * drops that one. A token the old main carries in its own layers stays
 * behind (the new variant's applies).
 */
function updateAttrsOnSwitch(
  b: PlanBuilder,
  pageId: Uuid,
  current: ShapeRecord,
  previousRaw: ShapeRecord,
  touched: string[],
  currentRoot: ShapeRecord,
  prevRoot: ShapeRecord,
  originRef: ShapeRecord,
  refRoot: ShapeRecord,
  filter: {
    skip?: ReadonlySet<string>;
    only?: ReadonlySet<string>;
    /**
     * Groups the copy overrode itself (`KeepSet.own`; default all): only their
     * loss is warned, and only they get the deliberate differences (a text
     * kept restyled, a same-value token carried). The rest is the old main's
     * own design, which the new variant replaces.
     */
    own?: ReadonlySet<string>;
  } = {},
): PairResult {
  const pr = selrectXY(prevRoot);
  const cr = selrectXY(currentRoot);
  const previous = movedShape(previousRaw, cr.x - pr.x, cr.y - pr.y) as Rec;
  const cur = current as Rec;
  const ref = originRef as Rec;
  // The main counterpart placed where the previous copy was: "no override".
  const rr = selrectXY(refRoot);
  const refAtPrev = movedShape(originRef, pr.x - rr.x, pr.y - rr.y) as Rec;
  const overridden = (attr: string) => !closeValue(previousRaw[attr], refAtPrev[attr]);
  const textAuto =
    current.type === 'text' && ['auto-height', 'auto-width'].includes(String(cur['growType']));
  const ops: ObjOperation[] = [];
  const updated = new Set<string>();
  /** Touched attrs already equal on both sides: their tokens may still differ. */
  const sameValue = new Set<string>();
  const lost: string[] = [];
  let restyled = false;
  /** Paint attrs carried as a recolour only (their other tokens stay the new main's). */
  const colorOnly = new Set<string>();
  const isOwn = (g: string) => !filter.own || filter.own.has(g);
  const groupOfAttr = (attr: string) => resolveSyncGroup(previousRaw.type, attr, syncAttrs(b.v221));
  let textGroups: Set<string> | undefined;
  const loss = (attr: string, why: string) => {
    if (DERIVED.has(attr) || (textAuto && (attr === 'width' || attr === 'height'))) return;
    const g = groupOfAttr(attr);
    if (g && !isOwn(g)) return;
    if (!overridden(attr)) return;
    lost.push(`${attr === 'content' && current.type === 'text' ? 'text' : attr} (${why})`);
  };
  for (const attr of updatableAttrs(b.v221)) {
    const group = groupOfAttr(attr);
    if (!group || !touched.includes(group)) continue;
    if (filter.skip?.has(group) || (filter.only && !filter.only.has(attr))) continue;
    if (textAuto && ['points', 'selrect', 'width', 'height', 'positionData'].includes(attr))
      continue;
    const allowed = allowedSwitchAttr(attr, current.type);
    const equal = deepEqual(previous[attr] ?? null, cur[attr] ?? null);
    const disagree =
      !['points', 'selrect', 'content'].includes(attr) &&
      !deepEqual(ref[attr] ?? null, cur[attr] ?? null);
    const typeChange = attr === 'content' && previousRaw.type !== current.type;
    if (equal) {
      if (allowed && !disagree && !typeChange && isOwn(group)) sameValue.add(attr);
      continue;
    }
    if (equalGeometry(previous, ref, attr)) continue;
    if (!allowed) {
      loss(
        attr,
        group === 'flip-group' ? 'a swap carries no flip' : `not kept on a ${current.type}`,
      );
      continue;
    }
    if (disagree) {
      // deliberate difference: a recolour lands on the new main's fills /
      // strokes when the two mains have the same colours but differ in
      // something else (stroke width, caps…)
      const recolored = PAINT_ATTRS.has(attr)
        ? transferColors(previous[attr], ref[attr], cur[attr], attr === 'fills' ? 'fill' : 'stroke')
        : undefined;
      if (!recolored) {
        loss(attr, 'the two components differ in it');
        continue;
      }
      ops.push({ type: 'set', attr, val: recolored, ignoreTouched: true });
      updated.add(attr);
      colorOnly.add(attr);
      continue;
    }
    if (typeChange) {
      loss(attr, `the layer is now a ${current.type}`);
      continue;
    }
    const textChange = current.type === 'text' && previousRaw.type === 'text' && attr === 'content';
    const pathChange = current.type === 'path' && ['points', 'selrect', 'content'].includes(attr);
    if (['selrect', 'points'].includes(attr) && !pathChange) {
      const fix =
        previous['layoutItemHSizing'] === 'fix' || previous['layoutItemVSizing'] === 'fix';
      if (!fix && (ref['width'] !== cur['width'] || ref['height'] !== cur['height'])) continue;
    }
    let val: unknown;
    if (textChange && b.v221) {
      const t = switchTextOverrides(
        previous['content'] as Rec,
        cur['content'] as Rec,
        ref['content'] as Rec,
        touched,
        filter.own ?? new Set(touched),
      );
      val = t.groups.size ? t.value : cur['content'];
      textGroups = t.groups;
      restyled = t.restyled;
      if (t.lostStyle) lost.push('text styles (the two components differ in them)');
    } else if (textChange) {
      const t = switchTextValue(
        previous['content'] as Rec,
        cur['content'] as Rec,
        ref['content'] as Rec,
        touched,
        isOwn('text-content-text'),
      );
      val = t.value;
      restyled = t.restyled === true;
      if (t.lostStyle && isOwn('text-content-attribute'))
        lost.push('text styles (the two components differ in them)');
    } else if (pathChange) {
      if (attr === 'content') loss('content', 'path edits are not carried (not implemented)');
      continue;
    } else if (['selrect', 'points'].includes(attr)) {
      const ps = previous['selrect'] as Rec;
      const cs = cur['selrect'] as Rec;
      const x = cs['x'] as number;
      const y = cs['y'] as number;
      // Penpot `switch-fixed-layout-geom-change-value` / `switch-geom-change-value`:
      // per axis, the copy's size survives only when the two variants share
      // it; otherwise (a fixed layout item included) the new variant's wins,
      // as the `width` / `height` attrs (and their "not kept" warning) do.
      const rs = (ref['selrect'] ?? {}) as Rec;
      const keepW = closeValue(rs['width'], cs['width']);
      const keepH = closeValue(rs['height'], cs['height']);
      const w = (keepW ? ps['width'] : cs['width']) as number;
      const h = (keepH ? ps['height'] : cs['height']) as number;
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
    if (deepEqual(val ?? null, cur[attr] ?? null)) {
      if (textChange) loss('content', 'the two components differ in its text and styles');
      continue;
    }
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

  // generate-update-tokens for the updated attrs (+ the same-value ones, see above)
  const prevTokens = (previousRaw['appliedTokens'] ?? {}) as Rec;
  const curTokens = (cur['appliedTokens'] ?? {}) as Rec;
  const nextTokens: Rec = { ...curTokens };
  const carried: string[] = [];
  const tokenGroups = new Set<string>();
  const styled = b.v221 && current.type === 'text' && previousRaw.type === 'text';
  const carry = (attr: string, removeMissing: boolean) => {
    // a text kept restyled has the new main's styles: their tokens stay the new main's
    if (attr === 'content' && restyled) return;
    for (const t of tokenAttrsOf(attr)) {
      if (styled && t in TOKEN_TEXT_GROUPS) continue;
      if (colorOnly.has(attr) && t !== 'fill' && t !== 'strokeColor') continue;
      const p = prevTokens[t];
      if (deepEqual(p ?? null, curTokens[t] ?? null)) continue;
      if (p === undefined || p === null) {
        if (removeMissing) delete nextTokens[t];
        continue;
      }
      nextTokens[t] = p;
      if (!carried.includes(t)) carried.push(t);
      if (!updated.has(attr)) {
        const g = groupOfAttr(attr);
        if (g) tokenGroups.add(g);
      }
    }
  };
  for (const attr of updated) carry(attr, true);
  for (const attr of sameValue) carry(attr, false);
  if (styled) {
    // 2.21: the token of a style goes with it, where the two mains agree on it
    const own = textOverrides(filter.own ?? touched);
    const mains = overrideGroups(ref['content'], cur['content'], 'before');
    const kept = (g: string) => own.has(g) && !mains.has(g);
    for (const t of Object.keys(TOKEN_TEXT_GROUPS)) {
      const p = prevTokens[t] ?? null;
      if (deepEqual(p, curTokens[t] ?? null)) continue;
      if (p === null) {
        if (tokenStyles(t).some(kept)) delete nextTokens[t];
      } else if (tokenStyles(t).every(kept)) {
        nextTokens[t] = p;
        carried.push(t);
        for (const g of [...TOKEN_TEXT_GROUPS[t]!, 'content-group']) tokenGroups.add(g);
      }
    }
  }
  const tokensChanged = !deepEqual(nextTokens, curTokens);

  const kept = [
    ...[...updated]
      .filter((a) => !DERIVED.has(a))
      .map((a) =>
        a === 'content' && current.type === 'text' ? (restyled ? 'text, restyled' : 'text') : a,
      ),
    ...carried.map((t) => `token ${t}`),
  ];
  if (!kept.length && updated.size) kept.push('size');
  if (ops.length === 0 && !tokensChanged) return { kept, lost };

  const groups = new Set([...updated].map(groupOfAttr).filter((g): g is string => !!g));
  const newTouched = new Set([...touchedOf(current), ...groups, ...tokenGroups]);
  if (textGroups) for (const t of textGroups) newTouched.add(t);
  else if (groups.has('content-group')) {
    for (const t of ['text-content-text', 'text-content-attribute', 'text-content-structure']) {
      if (touched.includes(t)) newTouched.add(t);
    }
  }
  b.ops(pageId, current.id as Uuid, [{ type: 'set-touched', touched: [...newTouched] }, ...ops]);
  if (ops.length) {
    const parents = parentsOf(b.objects(pageId), current.id as Uuid).filter(
      (p) => p.type === 'group' || p.type === 'bool',
    );
    if (parents.length) b.emit({ type: 'reg-objects', pageId, shapes: parents.map((p) => p.id) });
  }
  if (tokensChanged) {
    b.setAttrs(
      pageId,
      current.id as Uuid,
      { appliedTokens: nextTokens },
      { ignoreTouched: true, force: true },
    );
  }
  return { kept, lost };
}

// ---------------------------------------------------------------------------
// keep-touched: what the old copy overrode, and where it goes
// ---------------------------------------------------------------------------

interface KeepSet {
  /** The main at the end of the original copy's ref chain. */
  base: { root: ShapeRecord; objects: Objects };
  /** Shapes of the original copy with overrides (not swapped), with their ref chain's touched. */
  touched: Array<{ shape: ShapeRecord; touched: string[]; own: Set<string> }>;
  /** Nested copies swapped inside the original copy: moved over, not rewritten. */
  swapped: ShapeRecord[];
}

/**
 * Penpot `generate-keep-touched`, first half: the touched shapes of the
 * original copy (own touched ∪ the ref chain's, Penpot
 * `add-touched-from-ref-chain`), without the children of swapped copies
 * (they move with their swapped head, Penpot `child-of-swapped?`).
 */
function collectTouched(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  original: ShapeRecord,
): KeepSet | undefined {
  const base = findRemoteRoot(libs, objects, original);
  if (!base) {
    b.warn('overrides not carried over: the main of the original copy was not found');
    return undefined;
  }
  const tree = [original.id as Uuid, ...penpotChildrenIds(objects, original.id as Uuid)];
  // Penpot `get-outer-swaps`: heads swapped in an outer main, not in this copy.
  const outer = new Set<Uuid>();
  for (const id of tree.slice(1)) {
    const s = objects[id]!;
    if (isInstanceHead(s) && !isSwapped(s) && outerSwap(libs, objects, s, base.root.id as Uuid))
      outer.add(id);
  }
  const out: KeepSet = { base, touched: [], swapped: [] };
  for (const id of tree) {
    const s = objects[id]!;
    if (id !== original.id && underSwapped(objects, s, original.id as Uuid, outer)) continue;
    if (outer.has(id)) {
      b.warn(
        `"${String(s.name)}" was swapped in the main of an outer component; that swap is not carried over (not implemented): the new component's own layer is shown`,
      );
      continue;
    }
    const t = chainTouched(libs, objects, s);
    if (!t.length) continue;
    if (id !== original.id && isSwapped(s)) out.swapped.push(s);
    else
      out.touched.push({
        shape: s,
        touched: t,
        own: new Set(chainTouched(libs, objects, s, base.root.id as Uuid)),
      });
  }
  return out;
}

/**
 * Penpot `get-touched-from-ref-chain-until-target-ref` (no target): own
 * touched ∪ the chain's groups. With `stopAt` (the old main's root), only
 * the groups this copy overrode, by itself or through an outer main holding
 * it: not those the old main's own layers carry (its design, which the new
 * component replaces; losing them is not warned).
 */
function chainTouched(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  stopAt?: Uuid,
): string[] {
  const out = new Set(touchedOf(shape));
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findContentRef(libs, cur.objects, cur.shape);
    if (!ref) break;
    if (stopAt && inTree(ref.container.objects, ref.shape.id as Uuid, stopAt)) break;
    for (const t of touchedOf(ref.shape)) if (!isSwapMark(t)) out.add(t);
    cur = { objects: ref.container.objects, shape: ref.shape };
  }
  return [...out];
}

/** Penpot `child-of-swapped?`: an ancestor below the original copy was swapped. */
function underSwapped(
  objects: Objects,
  shape: ShapeRecord,
  baseId: Uuid,
  outer: Set<Uuid>,
): boolean {
  let cur = objects[shape.parentId as Uuid];
  const seen = new Set<string>();
  while (cur && cur.id !== baseId && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (isSwapped(cur) || outer.has(cur.id as Uuid)) return true;
    cur = objects[cur.parentId as Uuid];
  }
  return false;
}

/** Penpot `find-outer-swap`: a shape up the ref chain, outside `baseId`'s tree, has a swap slot. */
function outerSwap(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  baseId: Uuid,
): boolean {
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findContentRef(libs, cur.objects, cur.shape);
    if (!ref) return false;
    const objs = ref.container.objects;
    if (inTree(objs, ref.shape.id as Uuid, baseId)) return false;
    if (isSwapped(ref.shape)) return true;
    cur = { objects: objs, shape: ref.shape };
  }
  return false;
}

function inTree(objects: Objects, id: Uuid, rootId: Uuid): boolean {
  return id === rootId || parentsOf(objects, id).some((p) => p.id === rootId);
}

/**
 * Penpot `find-next-related-swap-shape-id`: the shape under `parent` (a
 * main shape) the swap slot `slot` belongs to, following `parent`'s ref
 * chain until a shape with that id shows up, then back down by `shapeRef`.
 */
function nextRelatedSwapShapeId(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  parent: ShapeRecord,
  slot: Uuid,
  depth = 0,
): Uuid | undefined {
  if (depth > 16) return undefined;
  const kids = penpotChildrenIds(objects, parent.id as Uuid)
    .map((id) => objects[id])
    .filter((x): x is ShapeRecord => !!x);
  if (kids.some((k) => k.id === slot)) return slot;
  const ref = findRefShape(libs, objects, parent, true);
  if (!ref) return undefined;
  const next = nextRelatedSwapShapeId(libs, ref.container.objects, ref.shape, slot, depth + 1);
  return next ? (kids.find((k) => k.shapeRef === next)?.id as Uuid | undefined) : undefined;
}

function componentLabel(c: ComponentRecord): string {
  const props = (c.variantProperties ?? []).map((p) => `${p.name}=${p.value}`).join(', ');
  return props ? `${componentFullName(c)} [${props}]` : componentFullName(c);
}

/** Sync groups of a paint override (what the structural fallback carries). */
const PAINT_GROUPS = new Set(['fill-group', 'stroke-group']);
const PAINT_ATTRS = new Set(['fills', 'strokes']);

/**
 * Structural slot of every shape below `baseId`: per level, its type class
 * (Penpot `generate-path`'s) and its index among the siblings of that class
 * (`container#0/shape#1` = the second shape inside the first container).
 * Names play no part: it relates the n-th path of two different icons.
 */
function structuralKeys(objects: Objects, baseId: Uuid): Map<Uuid, string> {
  const out = new Map<Uuid, string>();
  const walk = (id: Uuid, prefix: string) => {
    const counts = new Map<string, number>();
    for (const c of childIds(objects[id])) {
      const k = objects[c];
      if (!k) continue;
      const cls = TYPE_CLASS[k.type] ?? k.type;
      const n = counts.get(cls) ?? 0;
      counts.set(cls, n + 1);
      const key = `${prefix}${cls}#${n}`;
      out.set(c, key);
      walk(c, `${key}/`);
    }
  };
  walk(baseId, '');
  return out;
}

/** `container#0/shape#1` → `container#0/shape`: the siblings of one class. */
const groupOf = (key: string) => key.replace(/#\d+$/, '');

/** What a paint override looks like (to tell a group recoloured all alike). */
function paintOf(s: ShapeRecord): string {
  const t = (s['appliedTokens'] ?? {}) as Rec;
  return JSON.stringify([s['fills'] ?? null, s['strokes'] ?? null, t['fill'], t['strokeColor']]);
}

/**
 * Penpot `generate-keep-touched`, second half: each touched shape of the
 * original copy is related to the shape of the new copy with the same path
 * (names and container types from the mains, Penpot `generate-path`) and
 * gets its overrides where both components agree; each swapped nested copy
 * takes the place of its related shape (`keep-swapped-item`), or is dropped
 * when there is none (`drop-swapped-item`). What was kept goes to the diff
 * (a note on the copy); what was not, to the warnings.
 *
 * Deliberate difference: what no name path relates falls back to the
 * structural slot (`structuralKeys`: same type class and order among its
 * siblings), for paint overrides (fills, strokes and their tokens) and for
 * swapped copies landing on a nested copy; a group of siblings the old copy
 * recoloured all alike (an icon's paths) recolours every sibling of that
 * group in the new copy. Swapping Icon / Wind for Icon / Swell keeps the
 * accent stroke although their inner layers are named after the icon.
 * `size`: the copy's size was kept (`sizeToKeep`), so the geometry inside it
 * already follows through the constraints.
 */
function keepTouched(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  before: Objects,
  original: ShapeRecord,
  newRootId: Uuid,
  keep: KeepSet,
  comp: ComponentRecord,
  opts: {
    size?: { width: number; height: number };
    /** The old copy's layer path, for the warnings. */
    where: string;
    /** An explicit recolour follows in the same write (`SwapOptions.recolored`). */
    recolored: boolean;
  },
): void {
  const { base } = keep;
  const { size } = opts;
  // One colour on every visible vector paint of the old copy, overridden (by
  // the copy or along its ref chain): the whole new icon ends in it.
  const tint = opts.recolored
    ? undefined
    : wholeTint(before, original, keep, b.objects(pageId), newRootId);
  const vector = (s: ShapeRecord | undefined) => !!s && VECTOR_TYPES.has(String(s.type));
  /** Vector paint the caller recolours itself: not carried. */
  const skipPaint = (s: ShapeRecord | undefined) => opts.recolored && vector(s);
  /** Vector paint the tint or the caller's recolour covers: its loss is not warned. */
  const quietPaint = (s: ShapeRecord | undefined) => (!!tint || opts.recolored) && vector(s);
  const target = componentLabel(comp);
  const byPath = new Map<string, Uuid>();
  for (const [id, p] of shapePaths(b.objects(pageId), newRootId)) byPath.set(p, id);
  const refPaths = shapePaths(base.objects, base.root.id as Uuid);
  const newKeys = structuralKeys(b.objects(pageId), newRootId);
  const byKey = new Map<string, Uuid>();
  for (const [id, k] of newKeys) byKey.set(k, id);
  const baseKeys = structuralKeys(base.objects, base.root.id as Uuid);
  const kept: string[] = [];
  const label = (s: ShapeRecord) => (s.id === original.id ? 'the copy' : `"${String(s.name)}"`);
  /** Warnings name the copy by its layer path (the diff note sits on it already). */
  const where = (s: ShapeRecord) =>
    s.id === original.id ? `"${opts.where}"` : `"${String(s.name)}" in "${opts.where}"`;
  const skip = new Set(size ? ['geometry-group'] : []);
  const paintSkip = new Set([...skip, ...PAINT_GROUPS]);
  if (size) kept.push(`the copy (size ${round2(size.width)}×${round2(size.height)})`);
  /**
   * With the size kept, the new copy's layers take their constraint places
   * (geometry is not carried): a layer the copy moved, resized or rotated
   * inside itself loses that, said in the warnings.
   */
  const reshaped = size ? reshapedInside(libs, before, original, base, size) : undefined;
  const geometryLost = (s: ShapeRecord, own: Set<string>) =>
    !!reshaped && s.id !== original.id && own.has('geometry-group') && reshaped(s);
  const GEOMETRY_LOST =
    'position / size (the copy keeps its size: its layers take their constraint places)';
  const related = new Set<Uuid>([newRootId]);
  const pair = (
    s: ShapeRecord,
    touched: string[],
    own: Set<string>,
    relatedId: Uuid,
    refShape: ShapeRecord,
    only?: Set<string>,
  ) => {
    related.add(relatedId);
    const into = b.shape(pageId, relatedId)!;
    const r = updateAttrsOnSwitch(
      b,
      pageId,
      into,
      s,
      touched,
      b.shape(pageId, newRootId)!,
      original,
      refShape,
      base.root,
      {
        skip: skipPaint(s) || skipPaint(into) ? paintSkip : skip,
        own,
        ...(only ? { only } : {}),
      },
    );
    if (r.kept.length) kept.push(`${label(s)} (${r.kept.join(', ')})`);
    // the copy's own name: swapInto notes `renamed "old" → "new"` instead
    const lost = r.lost.filter(
      (l) =>
        !(s.id === original.id && l.startsWith('name ')) &&
        !(quietPaint(s) && /^(fills|strokes) /.test(l)),
    );
    if (!only && geometryLost(s, own)) lost.push(GEOMETRY_LOST);
    if (lost.length) b.warn(`overrides on ${where(s)} not kept in "${target}": ${lost.join('; ')}`);
  };
  const notKept = (s: ShapeRecord, groups: string[], own: Set<string>) => {
    const normal = groups.filter(
      (t) =>
        !isSwapMark(t) &&
        (!skip.has(t) || (t === 'geometry-group' && geometryLost(s, own))) &&
        own.has(t) &&
        !(quietPaint(s) && PAINT_GROUPS.has(t)),
    );
    if (normal.length)
      b.warn(
        `overrides on ${where(s)} not kept: "${target}" has no layer with the same name and parent path (${normal.join(', ')})`,
      );
  };

  // 1. by name path (Penpot)
  type Old = { shape: ShapeRecord; touched: string[]; own: Set<string> };
  const byRef = new Map<Uuid, Old>();
  const unmatched: Array<Old & { ref?: ShapeRecord }> = [];
  for (const t of keep.touched) {
    const ref = refChildOf(libs, before, t.shape, base.root.id as Uuid);
    if (ref) byRef.set(ref.shape.id as Uuid, t);
    const path = ref ? refPaths.get(ref.shape.id as Uuid) : undefined;
    const relatedId = path ? byPath.get(path) : undefined;
    if (!ref || !relatedId) {
      unmatched.push({ ...t, ...(ref ? { ref: ref.shape } : {}) });
      continue;
    }
    pair(t.shape, t.touched, t.own, relatedId, ref.shape);
  }

  // 2. by structural slot, paint only (deliberate difference, see above)
  /** Groups of siblings the old copy recoloured all alike: group → its first member. */
  const uniform = new Map<string, Uuid>();
  const members = new Map<string, Uuid[]>();
  for (const [id, k] of baseKeys) {
    const g = groupOf(k);
    members.set(g, [...(members.get(g) ?? []), id]);
  }
  for (const [g, ids] of members) {
    const olds = ids.map((id) => byRef.get(id));
    if (olds.some((o) => !o || !o.touched.some((t) => PAINT_GROUPS.has(t)))) continue;
    if (new Set(olds.map((o) => paintOf(o!.shape))).size === 1) uniform.set(g, ids[0]!);
  }
  const nonPaint = (t: string[]) => t.filter((g) => !PAINT_GROUPS.has(g));
  for (const u of unmatched) {
    const key = u.ref ? baseKeys.get(u.ref.id as Uuid) : undefined;
    const relatedId = key ? byKey.get(key) : undefined;
    if (!u.ref || !key || !relatedId || related.has(relatedId)) {
      // an extra member of a group recoloured alike: its paint went with the group
      notKept(u.shape, key && uniform.has(groupOf(key)) ? nonPaint(u.touched) : u.touched, u.own);
      continue;
    }
    related.add(relatedId);
    if (u.touched.some((t) => PAINT_GROUPS.has(t)) && !skipPaint(u.shape))
      pair(u.shape, u.touched, u.own, relatedId, u.ref, PAINT_ATTRS);
    notKept(u.shape, nonPaint(u.touched), u.own);
  }
  // the new copy's extra siblings in a group recoloured alike (Close's one
  // path → both paths of Share)
  for (const [id, k] of newKeys) {
    if (related.has(id) || opts.recolored) continue;
    const first = uniform.get(groupOf(k));
    const old = first ? byRef.get(first) : undefined;
    const ref = first ? base.objects[first] : undefined;
    if (old && ref) pair(old.shape, old.touched, old.own, id, ref, PAINT_ATTRS);
  }

  for (const s of keep.swapped) {
    const parentHead = headShape(before, s.parentId as Uuid);
    // 2.21: the old main's layer at the end of its positions' chain
    const place = hasSwapGroup(s)
      ? refChildOf(libs, before, s, base.root.id as Uuid, findRefShape)
      : undefined;
    const parentRef =
      place ??
      (parentHead ? refChildOf(libs, before, parentHead, base.root.id as Uuid) : undefined);
    const origRefId =
      (place?.shape.id as Uuid | undefined) ??
      (parentRef && !hasSwapGroup(s)
        ? nextRelatedSwapShapeId(libs, parentRef.objects, parentRef.shape, getSwapSlot(s)!)
        : undefined);
    const path = origRefId ? refPaths.get(origRefId) : undefined;
    let relatedId = path ? byPath.get(path) : undefined;
    if (!relatedId && origRefId) {
      // deliberate difference: the nested copy in the same structural slot
      const key = baseKeys.get(origRefId);
      const id = key ? byKey.get(key) : undefined;
      if (id && isInstanceHead(b.shape(pageId, id))) relatedId = id;
    }
    const related = relatedId ? b.shape(pageId, relatedId) : undefined;
    if (!related) {
      // drop-swapped-item: moved out of the old copy before; delete it now
      const sub = penpotChildrenIds(b.objects(pageId), s.id as Uuid).reverse();
      for (const id of sub) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
      b.emit({ type: 'del-obj', pageId, id: s.id });
      b.warn(
        `swapped copy "${String(s.name)}" not kept: "${target}" has no nested copy where it was (same name and parent path, or same place among its siblings); it was removed`,
      );
      continue;
    }
    // the slot's colour in each variant, read before `related` goes
    const oldSlot = parentRef ? uniformPaint(parentRef.objects, origRefId!) : undefined;
    const newSlot = uniformPaint(b.objects(pageId), related.id as Uuid);
    keepSwappedItem(b, libs, pageId, before, s, related, origRefId!);
    const recolor = swappedSlotColor(b, libs, pageId, before, s, oldSlot, newSlot, target);
    kept.push(`"${String(s.name)}" (swapped copy${recolor ? `, ${recolor}` : ''})`);
  }
  // what the per-layer rules left in the new main's colour (Alert's "!" dot)
  if (tint && recolorVectorsInto(b, pageId, newRootId, tint, `"${opts.where}"`) > 0)
    kept.push(`the colour ${tint.token ?? tint.hex} (every vector layer)`);
  if (kept.length) b.note(pageId, newRootId, `kept overrides: ${kept.join('; ')}`);
}

/**
 * The one paint (colour, opacity, token) of every visible stroke and solid
 * fill of the vector layers of `rootId`'s tree; undefined when they differ
 * or there is none. Hidden layers are not looked at (their paint shows
 * nowhere); `recolorVectorsInto` still recolours them, as CSS `currentColor`
 * would, so they match once shown.
 */
function uniformPaint(objects: Objects, rootId: Uuid): Recolor | undefined {
  const seen = new Map<string, Recolor>();
  for (const id of [rootId, ...getChildrenIds(objects, rootId)]) {
    const s = objects[id];
    if (!s || !VECTOR_TYPES.has(String(s.type)) || s['hidden'] === true) continue;
    const tokens = (s['appliedTokens'] ?? {}) as Rec;
    const add = (hex: unknown, opacity: unknown, token: unknown) => {
      if (typeof hex !== 'string') return;
      const c: Recolor = {
        hex,
        opacity: typeof opacity === 'number' ? opacity : 1,
        token: typeof token === 'string' ? token : null,
      };
      seen.set(JSON.stringify({ ...c, hex: hex.toLowerCase() }), c);
    };
    for (const st of (s['strokes'] as Rec[] | undefined) ?? [])
      if (st['hidden'] !== true) add(st['strokeColor'], st['strokeOpacity'], tokens['strokeColor']);
    for (const f of (s['fills'] as Rec[] | undefined) ?? [])
      add(f['fillColor'], f['fillOpacity'], tokens['fill']);
  }
  return seen.size === 1 ? [...seen.values()][0] : undefined;
}

const sameColor = (a: Recolor, b: Recolor) =>
  a.hex.toLowerCase() === b.hex.toLowerCase() && Math.abs(a.opacity - b.opacity) < 1e-6;

/**
 * Deliberate difference (keepTouched): the whole old copy was recoloured to
 * one paint (by itself or along its ref chain: the colour set on a main's
 * nested icon) and both mains are drawn in one same colour (two icons of a
 * set): that paint, for every visible vector paint of the new copy, whatever
 * its layers (Alert's "!" dot takes the colour of Wave's strokes). Mains of
 * other colours keep the per-layer rules (the variant's colour wins).
 */
function wholeTint(
  before: Objects,
  original: ShapeRecord,
  keep: KeepSet,
  newObjects: Objects,
  newRootId: Uuid,
): Recolor | undefined {
  const recolored = keep.touched.some(
    (t) => VECTOR_TYPES.has(String(t.shape.type)) && t.touched.some((g) => PAINT_GROUPS.has(g)),
  );
  if (!recolored) return undefined;
  const copy = uniformPaint(before, original.id as Uuid);
  const oldMain = uniformPaint(keep.base.objects, keep.base.root.id as Uuid);
  const newMain = uniformPaint(newObjects, newRootId);
  if (!copy || !oldMain || !newMain || !sameColor(oldMain, newMain)) return undefined;
  if (sameColor(copy, oldMain) && copy.token === oldMain.token) return undefined;
  return copy;
}

const samePaint = (a: Recolor, b: Recolor) => sameColor(a, b) && a.token === b.token;
const paintLabel = (c: Recolor) =>
  c.token ? `${c.token} (${c.hex.toLowerCase()})` : c.hex.toLowerCase();

/**
 * Deliberate difference (keepTouched): a swapped nested copy kept across a
 * switch whose two variants draw its slot in different colours (Secondary's
 * ink icon, Ghost's accent one; `oldSlot` / `newSlot`: the slot's one paint
 * in each). Unless the copy recoloured it itself, it takes the new
 * variant's colour: the old one was the old variant's design (shown as is,
 * or carried onto it by the swap), not the copy's. A colour the copy gave
 * it (paint touched, not the old slot's) stays, warned. Penpot keeps the
 * swapped copy as it is. Returns the diff note when recoloured.
 */
function swappedSlotColor(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  before: Objects,
  s: ShapeRecord,
  oldSlot: Recolor | undefined,
  newSlot: Recolor | undefined,
  target: string,
): string | undefined {
  if (!oldSlot || !newSlot || samePaint(oldSlot, newSlot)) return undefined;
  const mine = uniformPaint(before, s.id as Uuid);
  if (!mine || samePaint(mine, newSlot)) return undefined;
  const vectors = [s.id as Uuid, ...getChildrenIds(before, s.id as Uuid)]
    .map((id) => before[id])
    .filter((x): x is ShapeRecord => !!x && VECTOR_TYPES.has(String(x.type)));
  const painted = vectors.some((v) => touchedOf(v).some((g) => PAINT_GROUPS.has(g)));
  if (painted && !samePaint(mine, oldSlot)) {
    b.warn(
      `swapped copy "${String(s.name)}" keeps the colour ${paintLabel(mine)} the copy gave it; "${target}" draws it in ${paintLabel(newSlot)}`,
    );
    return undefined;
  }
  const main = findContentRef(libs, before, s);
  const mainPaint = main ? uniformPaint(main.container.objects, main.shape.id as Uuid) : undefined;
  if (mainPaint && samePaint(mainPaint, newSlot)) {
    // the icon's own colour: its paint back to its main's, no override left
    for (const v of vectors) {
      const ref = findRefShape(libs, before, v, true)?.shape as Rec | undefined;
      if (!ref) continue;
      const cur = b.shape(pageId, v.id as Uuid);
      if (!cur) continue;
      const tokens: Rec = { ...((cur['appliedTokens'] ?? {}) as Rec) };
      const refTokens = (ref['appliedTokens'] ?? {}) as Rec;
      for (const t of ['fill', 'strokeColor']) {
        if (refTokens[t] === undefined) delete tokens[t];
        else tokens[t] = refTokens[t];
      }
      b.setAttrs(
        pageId,
        v.id as Uuid,
        { fills: ref['fills'] ?? [], strokes: ref['strokes'] ?? [], appliedTokens: tokens },
        { ignoreTouched: true },
      );
      const touched = touchedOf(cur);
      const left = touched.filter((g) => !PAINT_GROUPS.has(g));
      if (left.length !== touched.length)
        b.ops(pageId, v.id as Uuid, [{ type: 'set-touched', touched: left }]);
    }
  } else recolorVectorsInto(b, pageId, s.id as Uuid, newSlot, `"${String(s.name)}"`);
  return `colour ${newSlot.token ?? newSlot.hex.toLowerCase()} of "${target}"`;
}

/**
 * Where a copy sits, for messages: its name, its ancestors' inside the copy
 * holding it, and the layer that copy sits in (`Nav / Alerts / Icon`).
 */
function layerPath(objects: Objects, shape: ShapeRecord): string {
  const names = [String(shape.name)];
  let cur = objects[shape.parentId as Uuid];
  const seen = new Set<string>();
  // up through the copy (its layers all have a shapeRef), then the first layer outside it
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(String(cur.name));
    if (!inCopy(cur)) break;
    cur = objects[cur.parentId as Uuid];
  }
  return names.join(' / ');
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * `prev` (the old copy's fills / strokes) differs from `ref` (the old main's)
 * only in colours, and `ref` and `cur` (the new main's) have the same
 * colours: `prev`'s colours on `cur`, item by item (an icon recoloured to
 * the accent keeps it on a new icon whose strokes have other caps or
 * width). Undefined otherwise (other overrides, other lengths, or mains of
 * other colours: then the variant's own colour wins, as in Penpot).
 */
function transferColors(
  prev: unknown,
  ref: unknown,
  cur: unknown,
  kind: 'fill' | 'stroke',
): Rec[] | undefined {
  if (!Array.isArray(prev) || !Array.isArray(ref) || !Array.isArray(cur)) return undefined;
  if (prev.length !== ref.length || prev.length !== cur.length || !prev.length) return undefined;
  const keys = [`${kind}Color`, `${kind}Opacity`, `${kind}ColorRefId`, `${kind}ColorRefFile`];
  const rest = (p: Rec) => Object.fromEntries(Object.entries(p).filter(([k]) => !keys.includes(k)));
  const out: Rec[] = [];
  for (let i = 0; i < prev.length; i++) {
    const p = prev[i] as Rec;
    const r = ref[i] as Rec;
    const c = { ...(cur[i] as Rec) };
    if (!deepEqual(rest(p), rest(r))) return undefined;
    if (!deepEqual(p, r)) {
      if (typeof p[`${kind}Color`] !== 'string' || typeof c[`${kind}Color`] !== 'string')
        return undefined;
      // the mains must agree on the colour (else the variant's own colour wins, as in Penpot)
      const color = (x: Rec) => [String(x[keys[0]!]).toLowerCase(), x[keys[1]!] ?? 1];
      if (!deepEqual(color(r), color(c))) return undefined;
      for (const k of keys) {
        if (p[k] === undefined) delete c[k];
        else c[k] = p[k];
      }
    }
    out.push(c);
  }
  return deepEqual(out, cur) ? undefined : out;
}

/**
 * The size the new copy keeps (keepTouched swaps): the old copy's, when it
 * was resized from its main (a geometry override along its ref chain) and
 * the new main has the old main's size. Otherwise undefined and Penpot's
 * rules apply (the new main's size; a switch keeps a touched size where
 * both mains agree, else warns).
 */
function sizeToKeep(
  keep: KeepSet,
  old: ShapeRecord,
  newMain: ShapeRecord | undefined,
): { width: number; height: number } | undefined {
  if (!newMain) return undefined;
  const own = keep.touched.find((t) => t.shape.id === old.id);
  if (!own?.touched.includes('geometry-group')) return undefined;
  const sz = (s: ShapeRecord) => {
    const sr = (s.selrect ?? {}) as unknown as Rec;
    return { w: Number(sr['width'] ?? s.width), h: Number(sr['height'] ?? s.height) };
  };
  const o = sz(old);
  const m = sz(keep.base.root);
  const n = sz(newMain);
  const close = (a: number, c: number) => Math.abs(a - c) < 1e-3;
  if (![o.w, o.h, m.w, m.h, n.w, n.h].every(Number.isFinite)) return undefined;
  if (close(o.w, m.w) && close(o.h, m.h)) return undefined;
  if (!close(n.w, m.w) || !close(n.h, m.h)) return undefined;
  return { width: o.w, height: o.h };
}

/**
 * For a switch that keeps the copy's size: which layers of the old copy sit
 * elsewhere than the old main's layer would after the same resize (its
 * constraints followed, in a scratch copy of the main): moved, resized or
 * rotated by the copy itself. Compared relative to the copy root.
 */
function reshapedInside(
  libs: Map<Uuid, ReplicaFile>,
  before: Objects,
  original: ShapeRecord,
  base: { root: ShapeRecord; objects: Objects },
  size: { width: number; height: number },
): (s: ShapeRecord) => boolean {
  const rootId = base.root.id as Uuid;
  const pageId = 'probe' as Uuid;
  const objects: Record<string, Rec> = {
    [ROOT_ID]: { id: ROOT_ID, type: 'frame', name: 'Root', parentId: ROOT_ID, frameId: ROOT_ID },
  };
  for (const id of [rootId, ...getChildrenIds(base.objects, rootId)])
    objects[id] = structuredClone(base.objects[id]) as Rec;
  objects[rootId] = { ...objects[rootId], parentId: ROOT_ID, frameId: ROOT_ID };
  objects[ROOT_ID]!['shapes'] = [rootId];
  const probe = new PlanBuilder({
    id: 'probe' as Uuid,
    name: 'probe',
    revn: 0,
    vern: 0,
    features: [],
    data: { pages: [pageId], pagesIndex: { [pageId]: { id: pageId, name: 'probe', objects } } },
    tokens: null,
  } as unknown as ReplicaFile);
  let ok = true;
  try {
    resizeWithConstraints(probe, pageId, rootId, size.width, size.height);
  } catch {
    ok = false;
  }
  const rel = (s: ShapeRecord | undefined, root: ShapeRecord | undefined) => {
    const o = selrectXY(root);
    return ((s?.points as Array<{ x: number; y: number }> | undefined) ?? []).map((p) => ({
      x: p.x - o.x,
      y: p.y - o.y,
    }));
  };
  return (s) => {
    // under a flex / grid board the layout places the layer, not its geometry
    const up = parentsOf(before, s.id as Uuid);
    const stop = up.findIndex((p) => p.id === original.id);
    if ((stop < 0 ? up : up.slice(0, stop + 1)).some((p) => hasLayout(p))) return false;
    const ref = refChildOf(libs, before, s, rootId);
    if (!ok || !ref) return true;
    const a = rel(s, original);
    const e = rel(probe.shape(pageId, ref.shape.id as Uuid), probe.shape(pageId, rootId));
    if (a.length !== e.length) return true;
    return a.some((p, i) => Math.abs(p.x - e[i]!.x) > 1e-2 || Math.abs(p.y - e[i]!.y) > 1e-2);
  };
}

/**
 * Penpot `keep-swapped-item`: the swapped copy `s` (moved to the root
 * before the old copy was deleted) goes into the parent of `related`, at
 * its index. It takes `related`'s place unless its position was overridden
 * (then it follows its parent's move; constraints are not applied when that
 * parent has another size). Its swap slot becomes `related`'s when it was
 * the slot it replaced; `related` is deleted.
 */
function keepSwappedItem(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  before: Objects,
  s: ShapeRecord,
  related: ShapeRecord,
  origRefId: Uuid,
): void {
  const parent = b.shape(pageId, related.parentId as Uuid)!;
  const pos = childIds(parent).indexOf(related.id as Uuid);
  b.emit({
    type: 'mov-objects',
    pageId,
    parentId: parent.id,
    shapes: [s.id],
    index: pos,
    allowAlteringCopies: true,
  });
  const origParent = before[s.parentId as Uuid];
  const now = b.shape(pageId, s.id as Uuid)!;
  let from = selrectXY(now);
  let to = selrectXY(related);
  if (touchedOf(s).includes('geometry-group')) {
    from = selrectXY(origParent);
    to = selrectXY(parent);
    const differs = (k: 'width' | 'height') =>
      Math.abs(Number(origParent?.[k] ?? 0) - Number(parent[k] ?? 0)) > 1e-3;
    if (origParent && (differs('width') || differs('height'))) {
      b.warn(
        `swapped copy "${String(s.name)}" keeps its own position; its new parent has another size and constraints are not applied`,
      );
    }
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
    const objects = b.objects(pageId);
    for (const id of [s.id as Uuid, ...getChildrenIds(objects, s.id as Uuid)]) {
      const sh = b.shape(pageId, id)!;
      const m = movedShape(sh, dx, dy);
      const patch: Rec = {};
      for (const k of ['selrect', 'points', 'x', 'y', 'content', 'positionData']) {
        if (m[k] !== undefined && (k !== 'content' || sh.type === 'path' || sh.type === 'bool'))
          patch[k] = m[k];
      }
      b.setAttrs(pageId, id, patch, { ignoreTouched: true });
    }
  }
  if (b.v221 && related.shapeRef) {
    const at = findRefShape(libs, b.objects(pageId), related);
    takePosition(b, libs, pageId, s.id as Uuid, related.shapeRef as Uuid, at);
    if (at) takeConstraints(b, pageId, s.id as Uuid, at.shape);
  } else if (getSwapSlot(s) === origRefId && related.shapeRef) {
    const t = touchedOf(now).filter((x) => !x.startsWith(SWAP_SLOT_PREFIX));
    t.push(`${SWAP_SLOT_PREFIX}${String(related.shapeRef)}`);
    b.ops(pageId, s.id as Uuid, [{ type: 'set-touched', touched: t }]);
  }
  const sub = penpotChildrenIds(b.objects(pageId), related.id as Uuid).reverse();
  for (const id of sub) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
  b.emit({ type: 'del-obj', pageId, id: related.id });
}

/** Follow shapeRefs until the ref is inside `baseId`'s tree (Penpot `find-shape-ref-child-of`). */
function refChildOf(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  baseId: Uuid,
  next: typeof findContentRef = findContentRef,
): { shape: ShapeRecord; objects: Objects } | undefined {
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = next(libs, cur.objects, cur.shape, true);
    if (!ref) return undefined;
    const objs = ref.container.objects;
    if (inTree(objs, ref.shape.id as Uuid, baseId)) return { shape: ref.shape, objects: objs };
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
    const ref = findContentRef(libs, cur.objects, cur.shape);
    if (!ref) return undefined;
    if (!ref.shape.shapeRef) return { root: ref.shape, objects: ref.container.objects };
    cur = { objects: ref.container.objects, shape: ref.shape };
  }
  return undefined;
}

export type { ComponentRecord };
