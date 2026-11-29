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
  componentFullName,
  findRefShape,
  findSwapSlot,
  getChildrenIds,
  getComponent,
  getSwapSlot,
  headShape,
  inAnyComponent,
  inCopy,
  isInstanceHead,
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
import { tokenAttrsOf, UPDATABLE_ATTRS } from './sync.ts';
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
  const oldName = String(shape.name);
  const parent = pre[shape.parentId as Uuid]!;
  const index = childIds(parent).indexOf(shape.id as Uuid);
  const keepProps: Rec = {};
  for (const k of SWAP_KEEP_ATTRS) if (shape[k] !== undefined) keepProps[k] = shape[k];
  const insideComp = inAnyComponent(pre, parent);
  const slot = insideComp ? findSwapSlot(libs, pre, shape) : undefined;

  // Keep-touched (variant switch): what to carry over, read before anything
  // changes; swapped nested copies are moved out of the old copy first so
  // they survive its deletion (Penpot `move-to-root-first`, which puts them
  // at index 0: appended here, so a copy sitting at the root keeps its index).
  const keep = opts.keepTouched ? collectTouched(b, libs, before, shape) : undefined;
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

  if (keep) keepTouched(b, libs, pageId, before, shape, rootId, keep, comp);
  // Penpot names the new copy after its main (the layer name is not a swap
  // keep-attr): say so, selectors by the old name stop matching.
  const newName = String(b.shape(pageId, rootId)?.name ?? '');
  if (newName !== oldName)
    b.note(pageId, rootId, `renamed "${oldName}" → "${newName}" (as Penpot)`);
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
 * Deliberate difference: a token applied on a touched attr whose value is
 * already the same on both sides (a stroke token that resolves to the new
 * main's colour) is carried too, with its group touched; Penpot only copies
 * the tokens of the attrs it rewrites, and drops that one.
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
  const loss = (attr: string, why: string) => {
    if (DERIVED.has(attr) || (textAuto && (attr === 'width' || attr === 'height'))) return;
    if (!overridden(attr)) return;
    lost.push(`${attr === 'content' && current.type === 'text' ? 'text' : attr} (${why})`);
  };
  for (const attr of UPDATABLE_ATTRS) {
    const group = resolveSyncGroup(previousRaw.type, attr);
    if (!group || !touched.includes(group)) continue;
    if (textAuto && ['points', 'selrect', 'width', 'height', 'positionData'].includes(attr))
      continue;
    const allowed = allowedSwitchAttr(attr, current.type);
    const equal = deepEqual(previous[attr] ?? null, cur[attr] ?? null);
    const disagree =
      !['points', 'selrect', 'content'].includes(attr) &&
      !deepEqual(ref[attr] ?? null, cur[attr] ?? null);
    const typeChange = attr === 'content' && previousRaw.type !== current.type;
    if (equal) {
      if (allowed && !disagree && !typeChange) sameValue.add(attr);
      continue;
    }
    if (equalGeometry(previous, ref, attr)) continue;
    if (!allowed) {
      loss(attr, `not kept on a ${current.type}`);
      continue;
    }
    if (disagree) {
      loss(attr, 'the two components differ in it');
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
    if (textChange)
      val = switchTextValue(
        previous['content'] as Rec,
        cur['content'] as Rec,
        ref['content'] as Rec,
        touched,
      );
    else if (pathChange) {
      if (attr === 'content') loss('content', 'path edits are not carried (not implemented)');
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
    if (deepEqual(val ?? null, cur[attr] ?? null)) {
      if (textChange) loss('content', 'the two components differ in text structure');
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
  const carry = (attr: string, removeMissing: boolean) => {
    for (const t of tokenAttrsOf(attr)) {
      const p = prevTokens[t];
      if (deepEqual(p ?? null, curTokens[t] ?? null)) continue;
      if (p === undefined || p === null) {
        if (removeMissing) delete nextTokens[t];
        continue;
      }
      nextTokens[t] = p;
      if (!carried.includes(t)) carried.push(t);
      if (!updated.has(attr)) {
        const g = resolveSyncGroup(previousRaw.type, attr);
        if (g) tokenGroups.add(g);
      }
    }
  };
  for (const attr of updated) carry(attr, true);
  for (const attr of sameValue) carry(attr, false);
  const tokensChanged = !deepEqual(nextTokens, curTokens);

  const kept = [
    ...[...updated]
      .filter((a) => !DERIVED.has(a))
      .map((a) => (a === 'content' && current.type === 'text' ? 'text' : a)),
    ...carried.map((t) => `token ${t}`),
  ];
  if (!kept.length && updated.size) kept.push('size');
  if (ops.length === 0 && !tokensChanged) return { kept, lost };

  const groups = new Set(
    [...updated].map((a) => resolveSyncGroup(previousRaw.type, a)).filter((g): g is string => !!g),
  );
  const newTouched = new Set([...touchedOf(current), ...groups, ...tokenGroups]);
  if (groups.has('content-group')) {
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
  touched: Array<{ shape: ShapeRecord; touched: string[] }>;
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
    if (isInstanceHead(s) && !getSwapSlot(s) && outerSwap(libs, objects, s, base.root.id as Uuid))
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
    if (id !== original.id && getSwapSlot(s)) out.swapped.push(s);
    else out.touched.push({ shape: s, touched: t });
  }
  return out;
}

/** Penpot `get-touched-from-ref-chain-until-target-ref` (no target): own touched ∪ the chain's groups. */
function chainTouched(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
): string[] {
  const out = new Set(touchedOf(shape));
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
    if (!ref) break;
    for (const t of touchedOf(ref.shape)) if (!t.startsWith(SWAP_SLOT_PREFIX)) out.add(t);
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
    if (getSwapSlot(cur) || outer.has(cur.id as Uuid)) return true;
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
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
    if (!ref) return false;
    const objs = ref.container.objects;
    if (inTree(objs, ref.shape.id as Uuid, baseId)) return false;
    if (getSwapSlot(ref.shape)) return true;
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

/**
 * Penpot `generate-keep-touched`, second half: each touched shape of the
 * original copy is related to the shape of the new copy with the same path
 * (names and container types from the mains, Penpot `generate-path`) and
 * gets its overrides where both components agree; each swapped nested copy
 * takes the place of its related shape (`keep-swapped-item`), or is dropped
 * when there is none (`drop-swapped-item`). What was kept goes to the diff
 * (a note on the copy); what was not, to the warnings.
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
): void {
  const { base } = keep;
  const target = componentLabel(comp);
  const byPath = new Map<string, Uuid>();
  for (const [id, p] of shapePaths(b.objects(pageId), newRootId)) byPath.set(p, id);
  const refPaths = shapePaths(base.objects, base.root.id as Uuid);
  const kept: string[] = [];
  const label = (s: ShapeRecord) => (s.id === original.id ? 'the copy' : `"${String(s.name)}"`);

  for (const { shape: s, touched } of keep.touched) {
    const ref = refChildOf(libs, before, s, base.root.id as Uuid);
    const path = ref ? refPaths.get(ref.shape.id as Uuid) : undefined;
    const relatedId = path ? byPath.get(path) : undefined;
    if (!ref || !relatedId) {
      const normal = touched.filter((t) => !t.startsWith(SWAP_SLOT_PREFIX));
      if (normal.length)
        b.warn(
          `overrides on ${label(s)} not kept: "${target}" has no layer with the same name and parent path (${normal.join(', ')})`,
        );
      continue;
    }
    const r = updateAttrsOnSwitch(
      b,
      pageId,
      b.shape(pageId, relatedId)!,
      s,
      touched,
      b.shape(pageId, newRootId)!,
      original,
      ref.shape,
      base.root,
    );
    if (r.kept.length) kept.push(`${label(s)} (${r.kept.join(', ')})`);
    if (r.lost.length)
      b.warn(`overrides on ${label(s)} not kept in "${target}": ${r.lost.join('; ')}`);
  }

  for (const s of keep.swapped) {
    const slot = getSwapSlot(s)!;
    const parentHead = headShape(before, s.parentId as Uuid);
    const parentRef = parentHead
      ? refChildOf(libs, before, parentHead, base.root.id as Uuid)
      : undefined;
    const origRefId = parentRef
      ? nextRelatedSwapShapeId(libs, parentRef.objects, parentRef.shape, slot)
      : undefined;
    const path = origRefId ? refPaths.get(origRefId) : undefined;
    const relatedId = path ? byPath.get(path) : undefined;
    const related = relatedId ? b.shape(pageId, relatedId) : undefined;
    if (!related) {
      // drop-swapped-item: moved out of the old copy before; delete it now
      const sub = penpotChildrenIds(b.objects(pageId), s.id as Uuid).reverse();
      for (const id of sub) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
      b.emit({ type: 'del-obj', pageId, id: s.id });
      b.warn(
        `swapped copy "${String(s.name)}" not kept: "${target}" has no layer where it was (same name and parent path); it was removed`,
      );
      continue;
    }
    keepSwappedItem(b, pageId, before, s, related, origRefId!);
    kept.push(`"${String(s.name)}" (swapped copy)`);
  }
  if (kept.length) b.note(pageId, newRootId, `kept overrides: ${kept.join('; ')}`);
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
  if (getSwapSlot(s) === origRefId && related.shapeRef) {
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
): { shape: ShapeRecord; objects: Objects } | undefined {
  let cur: { objects: Objects; shape: ShapeRecord } = { objects, shape };
  for (let i = 0; i < 16; i++) {
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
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
    const ref = findRefShape(libs, cur.objects, cur.shape, true);
    if (!ref) return undefined;
    if (!ref.shape.shapeRef) return { root: ref.shape, objects: ref.container.objects };
    cur = { objects: ref.container.objects, shape: ref.shape };
  }
  return undefined;
}

export type { ComponentRecord };
