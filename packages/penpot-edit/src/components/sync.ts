/**
 * Main → copy synchronisation inside one file: the changes the Penpot
 * editor adds after any edit of a component main (its "component sync"),
 * and the reset of overrides (the same algorithm with `reset`).
 *
 * The editor does this client side: after each local commit it looks for
 * mains the commit changed (`components-changed` in files/changes.cljc),
 * and for each one runs `generate-sync-file` (logic/libraries.cljc) on the
 * current file: every copy head of that component, deepest first, is synced
 * with `generate-sync-shape-direct` — attributes whose sync group the copy
 * has not touched take the main's value (repositioned to the copy), children
 * added / removed / reordered in the main are added / removed / reordered in
 * the copy. Nested copies inside other mains are copies too, so a sync can
 * change another main, which syncs its own copies next (copies of copies).
 * Deleting a child of a main also deletes its counterparts in the copies
 * right away (`propagated-copy-deletions` in logic/shapes.cljc).
 *
 * Opening a file in the editor does NOT run this (checked with the oracle):
 * an edit that reaches the backend without it leaves the copies stale. So
 * the engine adds it to every write (`withComponentSync`, used by
 * `executeWrite`). Recorded editor output: see README "Component sync".
 */
import { withMainTokens } from '../tokens/resync.ts';
import { randomUUID } from 'node:crypto';
import type { Change, ObjOperation } from '@penpot-tools/penpot-model';
import { toCamel } from '@penpot-tools/penpot-model';
import {
  resizeShape,
  translate,
  type Matrix,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { closeAttrs, closeNum, resolveSyncGroup, syncAttrs, SYNC_ATTRS } from '../apply/touched.ts';
import {
  mergeOverrides,
  textOverrides,
  TOKEN_TEXT_GROUPS,
  tokenStyles,
} from '../apply/text-overrides.ts';
import { deepEqual } from '../apply/util.ts';
import { isPenpot221File } from '../client/save-command.ts';
import { layerPath } from '../diff.ts';
import type { DiffEntry, Precondition, ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { capturePreconditions } from '../preconditions.ts';
import { PlanBuilder, preconditionsFor } from './builder.ts';
import { followParent, movedShape, selrectXY } from './geometry.ts';
import { LAYOUT_CHILD_ATTRS, SWAP_KEEP_ATTRS } from './instantiate.ts';
import { modComponent } from './create.ts';
import {
  childIds,
  cleanPath,
  ComponentError,
  componentContainer,
  componentFullName,
  componentShape,
  componentShapeById,
  findContentRef,
  findRefShape,
  findSwapSlot,
  getChildrenIds,
  getComponent,
  getParentIds,
  getSwapSlot,
  hasLayout,
  hasSwapGroup,
  inCopy,
  isInstanceHead,
  isMainInstance,
  isSwapped,
  libraryMap,
  locateShape,
  parentsOf,
  ROOT_ID,
  splitGroupName,
  touchedOf,
  type ComponentContainer,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type Rec,
  type RefShape,
  type ShapeRecord,
} from './model.ts';
import {
  contentFactor,
  flipDifference,
  flipsOf,
  frameInParent,
  frameOf,
  frameOn,
  inFrame,
  mirrored,
  mirrorOf,
  ownTurnDifference,
  resetFrame,
  turned,
  withContentScale,
  type Flips,
  type Frame,
} from './placement.ts';
import { authoredConstraints, constraintKept, constraintSize, sizedLike, sizeOf } from './sized.ts';
import { CONSTRAINT_ATTRS, setSwapRef, takeConstraints, takePosition } from './swap-position.ts';
import { textChangeValue } from './text.ts';
import { remapGridCells } from '../layout/grid-cells.ts';

/** Penpot `updatable-attrs`: synced attrs minus swap-keep ones and grid cells. */
export const UPDATABLE_ATTRS: readonly string[] = Object.keys(SYNC_ATTRS).filter(
  (a) => !(SWAP_KEEP_ATTRS as readonly string[]).includes(a) && a !== 'layoutGridCells',
);
const UPDATABLE_ATTRS_221: readonly string[] = Object.keys(syncAttrs(true)).filter(
  (a) => !(SWAP_KEEP_ATTRS as readonly string[]).includes(a) && a !== 'layoutGridCells',
);
export const updatableAttrs = (v221: boolean): readonly string[] =>
  v221 ? UPDATABLE_ATTRS_221 : UPDATABLE_ATTRS;
const FLIP_ATTRS = new Set(['flipX', 'flipY']);
const DRIFTING = new Set(['x', 'y', 'width', 'height', 'selrect', 'points']);

/** Penpot `position-data-close?`: entry by entry, numbers with tolerance, the rest exact. */
function positionDataClose(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((x: Rec, i) => {
    const y = b[i] as Rec;
    if (!x || !y) return x === y;
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    for (const k of keys) {
      const u = x[k];
      const v = y[k];
      if (typeof u === 'number' && typeof v === 'number') {
        if (!closeNum(u, v)) return false;
      } else if (!deepEqual(u ?? null, v ?? null)) return false;
    }
    return true;
  });
}

const PATH_NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/**
 * Path data as Penpot compares it (segments and their numbers, not their
 * spelling): `M816.0,83.0L…` as the editor saves it equals `M816,83L…` as
 * penpot-geom writes it.
 */
function samePathData(a: string, b: string): boolean {
  if (a.replace(PATH_NUMBER, '#') !== b.replace(PATH_NUMBER, '#')) return false;
  const na = a.match(PATH_NUMBER) ?? [];
  const nb = b.match(PATH_NUMBER) ?? [];
  return na.length === nb.length && na.every((x, i) => closeNum(Number(x), Number(nb[i])));
}

/** Penpot `attr-equal?` (libraries.cljc). */
export function attrEqual(attr: string, origin: Rec, dest: Rec): boolean {
  const a = origin[attr];
  const b = dest[attr];
  if (deepEqual(a ?? null, b ?? null)) return true;
  if (attr === 'points') {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && closeAttrs(attr, a, b);
  }
  if (DRIFTING.has(attr)) return closeAttrs(attr, a, b);
  if (attr === 'positionData') return positionDataClose(a, b);
  if (attr === 'content' && typeof a === 'string' && typeof b === 'string')
    return samePathData(a, b);
  if (attr === 'constraintsH') return (a ?? 'left') === (b ?? 'left');
  if (attr === 'constraintsV') return (a ?? 'top') === (b ?? 'top');
  if (attr === 'flipX' || attr === 'flipY') return !!a === !!b;
  if (attr === 'contentScale') return closeNum(a ?? 1, b ?? 1);
  return false;
}

/**
 * Penpot `shape-attr->token-attrs` for the synced attrs: the token bindings
 * that follow an attr when a sync (or a keep-touched swap) copies it.
 *
 * Deliberate differences: Penpot maps no token to `layout-gap` (`row-gap` /
 * `column-gap` tokens are applied to it) nor to a text's `content` (where
 * `text-case` / `text-decoration` live), so a main edit there leaves the
 * copies' bindings stale (the value synced, the old token kept: lint's
 * `stale-token-value`). Here they follow the value.
 */
export function tokenAttrsOf(attr: string): string[] {
  switch (attr) {
    case 'layoutGap':
      return ['rowGap', 'columnGap'];
    case 'content':
      return ['textCase', 'textDecoration'];
    case 'fills':
      return ['fill'];
    case 'strokes':
      return [
        'strokeWidth',
        'strokeWidthTop',
        'strokeWidthRight',
        'strokeWidthBottom',
        'strokeWidthLeft',
        'strokeColor',
      ];
    case 'layoutPadding':
      return ['p1', 'p2', 'p3', 'p4'];
    case 'layoutItemMargin':
      return ['m1', 'm2', 'm3', 'm4'];
    case 'fontSize':
    case 'letterSpacing':
    case 'fontFamily':
    case 'fontWeight':
      return [attr, 'typography'];
    case 'lineHeight':
      return ['lineHeight', 'typography'];
    case 'r1':
    case 'r2':
    case 'r3':
    case 'r4':
    case 'shadow':
    case 'width':
    case 'height':
    case 'layoutItemMinW':
    case 'layoutItemMaxW':
    case 'layoutItemMinH':
    case 'layoutItemMaxH':
    case 'opacity':
    case 'rotation':
    case 'x':
    case 'y':
      return [attr];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// One copy: generate-sync-shape-direct
// ---------------------------------------------------------------------------

interface SyncCtx {
  b: PlanBuilder;
  pageId: Uuid;
  libs: Map<Uuid, ReplicaFile>;
  rootInst: ShapeRecord;
  rootMain: ShapeRecord;
  initialRoot: boolean;
  reset: boolean;
  /** update-main: the main takes the copy's values. */
  toMain?: boolean;
  /** Mains that take their layout in this update-main: it pushes nothing of their children yet (2.21). */
  newLayouts?: Set<Uuid>;
  /**
   * The main's shape as it was before the write (in-file sync only): a copy
   * text whose content the copy overrode is rewritten only when its main's
   * text changed.
   */
  before?: Objects;
  /** How the copy's root carries the main, and carried it before the write. */
  frame: Frame;
  frameBefore?: Frame;
  /** What the layers above add, outermost first: a flip of their own, or the main's in a layer that keeps its place. */
  turns: readonly Turn[];
  /** How many times bigger the copy shows the main's content (2.21), now and before the write. */
  content: number;
  contentBefore: number;
}

interface Turn {
  now: Matrix;
  before: Matrix;
  flips: Flips;
  flipsBefore: Flips;
}

/** `main` where it goes in the copy (`before`: where it went before the write). */
function reposition(ctx: SyncCtx, main: ShapeRecord, before = false): ShapeRecord {
  const frame = before ? ctx.frameBefore! : ctx.frame;
  const root = frame.main ?? (before ? ctx.before![ctx.rootMain.id as Uuid]! : ctx.rootMain);
  const placed = ctx.turns.reduce(
    (s, t) => turned(s, before ? t.before : t.now),
    inFrame(main, root, frame),
  );
  return withContentScale(placed, before ? ctx.contentBefore : ctx.content);
}

/** The flips of `main` there. */
function expectedFlips(ctx: SyncCtx, main: ShapeRecord, before = false): Flips {
  const frame = before ? ctx.frameBefore! : ctx.frame;
  return ctx.turns.reduce(
    (f, t) => flipDifference(f, before ? t.flipsBefore : t.flips),
    flipDifference(flipsOf(main), frame.flips),
  );
}

/** `main` before the write, when it can be placed as it was. */
const mainBefore = (ctx: SyncCtx, main: ShapeRecord): ShapeRecord | undefined =>
  ctx.frameBefore && ctx.before?.[main.id as Uuid];

function groupParents(objects: Objects, id: Uuid): Uuid[] {
  return parentsOf(objects, id)
    .filter((p) => p.type === 'group' || p.type === 'bool')
    .map((p) => p.id as Uuid);
}

/** Penpot `update-attrs` (+ check-detached-main, check-swapped-main, tokens). */
function updateAttrs(ctx: SyncCtx, inst: ShapeRecord, main: ShapeRecord): void {
  const { b, pageId } = ctx;
  const omit = !ctx.reset;
  const dest = inst as Rec;
  const touched = touchedOf(inst);
  const table = syncAttrs(b.v221);
  const swappedHead = hasSwapGroup(inst) && inst.id === ctx.rootInst.id;
  const origin = omit
    ? withOwnTextSize(reposition(ctx, main) as Rec, dest, touched)
    : (reposition(ctx, main) as Rec);
  // The main's values before the write, placed the same way: an attribute
  // the write left as it was (relative to the main's root: a main that only
  // moved changes nothing) has nothing to take, whatever the copy shows.
  const prior = omit ? priorOrigin(ctx, main, dest, touched) : undefined;
  const ops: ObjOperation[] = [];
  for (const attr of updatableAttrs(b.v221)) {
    // the main keeps its letters: its glyphs move with its box (`withMainValues`)
    if (ctx.toMain && b.v221 && attr === 'positionData' && !('positionData' in origin)) continue;
    // a text resized with its board was measured in no main: its own glyphs hold in the same box
    if (
      b.v221 &&
      omit &&
      attr === 'positionData' &&
      !origin[attr] &&
      attrEqual('selrect', origin, dest) &&
      deepEqual(origin['content'], dest['content'])
    )
      continue;
    // a swapped copy takes them from its position (`takeConstraints`)
    if (omit && swappedHead && CONSTRAINT_ATTRS.includes(attr)) continue;
    // the main's flip mirrors a geometry of its own (`syncRec`), flags included
    if (omit && FLIP_ATTRS.has(attr) && touched.includes('geometry-group')) continue;
    const group =
      resolveSyncGroup(origin['type'] as string, attr, table) ??
      resolveSyncGroup(inst.type, attr, table);
    const isTouched = !!group && touched.includes(group);
    const equal = attrEqual(attr, origin, dest);
    const resetPos =
      origin['type'] === 'text' &&
      attr === 'positionData' &&
      !equal &&
      touched.includes('geometry-group');
    const textChange = omit && origin['type'] === 'text' && attr === 'content' && isTouched;
    if (equal || (isTouched && omit && !textChange)) continue;
    // Penpot syncs every attribute on every sync: an overridden text is
    // rewritten with `text-change-value` (dropping the leaf attrs the copy's
    // own editing stored), a hugging copy reset to its main's size for the
    // layout to put back, and the copy listed as synced for nothing.
    if (prior && attrEqual(attr, origin, prior)) continue;
    // glyphs scaled by a factor are only close: measured again
    const val =
      resetPos || (attr === 'positionData' && ctx.content !== 1)
        ? null
        : textChange
          ? b.v221
            ? mergeOverrides(
                dest['content'] as Rec,
                origin['content'] as Rec,
                textOverrides(touched),
              )
            : keepOwnLeafAttrs(
                textChangeValue(dest['content'] as Rec, origin['content'] as Rec, touched),
                dest['content'] as Rec,
              )
          : origin[attr];
    if (deepEqual(val ?? null, dest[attr] ?? null)) continue;
    // `text-change-value` drops the editor's draft `key`s: the same content
    // without them is no change (Penpot rewrites it and resets the text's
    // layout for nothing).
    if (textChange && deepEqual(withoutKeys(val), withoutKeys(dest[attr]))) continue;
    if (textChange) ops.push({ type: 'set', attr: 'positionData', val: null, ignoreTouched: true });
    ops.push({
      type: 'set',
      attr,
      val: val === undefined ? null : structuredClone(val),
      ignoreTouched: true,
    });
  }
  if (dest['type'] === 'text') followGeometry(dest, ops);
  if (ops.length) {
    b.ops(pageId, inst.id as Uuid, ops);
    const groups = groupParents(b.objects(pageId), inst.id as Uuid);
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
    if (hasSwapGroup(inst)) setSwapRef(b, pageId, inst.id as Uuid, main.id as Uuid, false);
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
  // generate-update-tokens: token attrs of every synced attr whose group is not touched
  const tokenAttrs = new Set<string>();
  for (const attr of Object.keys(table)) {
    if (attr === 'layoutGridCells') continue;
    const group =
      resolveSyncGroup(main.type, attr, table) ?? resolveSyncGroup(inst.type, attr, table);
    if (omit && group && touched.includes(group)) continue;
    for (const t of tokenAttrsOf(attr)) tokenAttrs.add(t);
  }
  if (b.v221 && inst.type === 'text') {
    // the styles of a text live in its content: their tokens follow its groups
    const own = omit ? textOverrides(touched) : new Set<string>();
    for (const t of Object.keys(TOKEN_TEXT_GROUPS)) {
      if (tokenStyles(t).some((g) => own.has(g))) tokenAttrs.delete(t);
      else tokenAttrs.add(t);
    }
  }
  const cur = b.shape(pageId, inst.id as Uuid)!;
  const orig = (main['appliedTokens'] ?? {}) as Rec;
  // the main's bindings as they were: nothing to take
  if (prior && deepEqual(prior['appliedTokens'] ?? {}, orig)) return;
  const now = (cur['appliedTokens'] ?? {}) as Rec;
  const next: Rec = { ...now };
  for (const t of tokenAttrs) {
    if (deepEqual(orig[t] ?? null, now[t] ?? null)) continue;
    if (orig[t] === undefined || orig[t] === null) delete next[t];
    else next[t] = orig[t];
  }
  if (!deepEqual(next, now)) {
    b.setAttrs(
      pageId,
      inst.id as Uuid,
      { appliedTokens: next },
      { ignoreTouched: true, force: true },
    );
  }
}

/**
 * Penpot `with-own-text-size` (2.20): a copy text whose content group is
 * touched keeps its own size on the axes its content sets (auto-width: both,
 * auto-height: height; not an axis where it fills its layout parent), so the
 * main's size there is no change to sync. Its position, rotation and other
 * axis still follow the main. Without it the sync shrank an overridden longer
 * label to the main's box, and its hugging copy with it, until something
 * measured the text again (nothing did when measurement failed: clipped).
 * The grow type is the one the copy ends with (its own when that group is
 * touched).
 */
function withOwnTextSize(origin: Rec, dest: Rec, touched: readonly string[]): Rec {
  if (dest['type'] !== 'text' || origin['type'] !== 'text') return origin;
  if (!touched.includes('content-group')) return origin;
  const growGroup = resolveSyncGroup('text', 'growType');
  const grow = growGroup && touched.includes(growGroup) ? dest['growType'] : origin['growType'];
  const ownW = grow === 'auto-width' && dest['layoutItemHSizing'] !== 'fill';
  const ownH =
    (grow === 'auto-width' || grow === 'auto-height') && dest['layoutItemVSizing'] !== 'fill';
  if (!ownW && !ownH) return origin;
  const sr = origin['selrect'] as Rec;
  const own = dest['selrect'] as Rec;
  const width = ownW ? Number(own['width']) : Number(sr['width']);
  const height = ownH ? Number(own['height']) : Number(sr['height']);
  if (width === Number(sr['width']) && height === Number(sr['height'])) return origin;
  return { ...origin, ...resizeShape(origin as unknown as StoredGeometry, width, height) };
}

/**
 * `main` as it was before the write, placed on the copy as `reposition`
 * places it now (by its root then), or undefined when the write created it
 * (or the sync has no before: reset, library sync).
 */
function priorOrigin(
  ctx: SyncCtx,
  main: ShapeRecord,
  dest: Rec,
  touched: readonly string[],
): Rec | undefined {
  const was = mainBefore(ctx, main);
  return was && withOwnTextSize(reposition(ctx, was, true) as Rec, dest, touched);
}

const NODE_KEYS = new Set(['children', 'text', 'key', 'type']);

/**
 * `next` (the content a sync gives a copy text) with the attrs each node of
 * the copy's own content has and the same node of `next` lacks: what the
 * copy's editing stored there (Penpot's `change-text` writes `lineHeight`,
 * `textAlign`, `textDirection` on every leaf) is not something the main
 * changed. Nodes are matched by position; a node of `next` the copy does
 * not have is left as it is.
 */
function keepOwnLeafAttrs(next: Rec, own: Rec | undefined): Rec {
  if (!own || typeof own !== 'object') return next;
  const out: Rec = { ...next };
  for (const [k, v] of Object.entries(own)) {
    if (NODE_KEYS.has(k) || k in next) continue;
    out[k] = structuredClone(v);
  }
  const kids = next['children'];
  const ownKids = own['children'];
  if (Array.isArray(kids) && Array.isArray(ownKids)) {
    out['children'] = (kids as Rec[]).map((c, i) =>
      c && typeof c === 'object' ? keepOwnLeafAttrs(c, ownKids[i] as Rec | undefined) : c,
    );
  }
  return out;
}

function withoutKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutKeys);
  if (!v || typeof v !== 'object') return v ?? null;
  const out: Rec = {};
  for (const [k, x] of Object.entries(v as Rec)) if (k !== 'key') out[k] = withoutKeys(x);
  return out;
}

const TEXT_BOX_ATTRS = new Set(['x', 'y', 'width', 'height', 'selrect', 'points', 'transform']);

/**
 * A copy text whose box the sync moves but whose `positionData` it keeps
 * (its content group is touched, or the main's is equal): the glyphs must
 * move with the box. Penpot leaves them as they were (the editor re-lays the
 * text out on render); stored here, every later reflow shifts those stale
 * glyphs again and they drift a little further from their box each write.
 * Same size: translate them; any other change: clear them (the layout pass
 * measures the text again).
 */
function followGeometry(dest: Rec, ops: ObjOperation[]): void {
  const sets = ops.filter((o): o is Extract<ObjOperation, { type: 'set' }> => o.type === 'set');
  if (!sets.some((o) => TEXT_BOX_ATTRS.has(o.attr))) return;
  if (sets.some((o) => o.attr === 'positionData')) return;
  const pd = dest['positionData'];
  if (!Array.isArray(pd) || pd.length === 0) return;
  const val = (attr: string) => {
    const o = sets.find((s) => s.attr === attr);
    return o ? o.val : dest[attr];
  };
  const a = dest['selrect'] as Rec | undefined;
  const b = val('selrect') as Rec | undefined;
  const sameFrame =
    !!a &&
    !!b &&
    Math.abs(Number(a['width']) - Number(b['width'])) < 1e-6 &&
    Math.abs(Number(a['height']) - Number(b['height'])) < 1e-6 &&
    deepEqual(val('transform') ?? null, dest['transform'] ?? null);
  let next: unknown = null;
  if (sameFrame) {
    const dx = Number(b['x']) - Number(a['x']);
    const dy = Number(b['y']) - Number(a['y']);
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return;
    next = (pd as Rec[]).map((e) => ({
      ...e,
      ...(typeof e['x'] === 'number' ? { x: e['x'] + dx } : {}),
      ...(typeof e['y'] === 'number' ? { y: e['y'] + dy } : {}),
    }));
  }
  ops.push({ type: 'set', attr: 'positionData', val: next, ignoreTouched: true } as ObjOperation);
}

/** Penpot `propagate-attrs`: copy `attrs` from origin unless their group is touched (when omitting). */
function propagate(
  ctx: SyncCtx,
  dest: ShapeRecord,
  origin: ShapeRecord,
  attrs: readonly string[],
): void {
  const touched = touchedOf(dest);
  const patch: Rec = {};
  for (const k of attrs) {
    const g = resolveSyncGroup(origin.type, k) ?? resolveSyncGroup(dest.type, k);
    if (!ctx.reset && g && touched.includes(g)) continue;
    if (!deepEqual(dest[k] ?? null, origin[k] ?? null)) patch[k] = origin[k] ?? null;
  }
  ctx.b.setAttrs(ctx.pageId, dest.id as Uuid, patch, { ignoreTouched: true });
}

/** Penpot `update-flex-child-copy-attrs`. */
function flexChildAttrs(
  ctx: SyncCtx,
  inst: ShapeRecord,
  main: ShapeRecord,
  mainCC: ComponentContainer,
): void {
  const { b, pageId } = ctx;
  const sizing = ['layoutItemHSizing', 'layoutItemVSizing'].filter(
    (k) => main[k] === 'auto' || main[k] === 'fix',
  );
  if (sizing.length) propagate(ctx, inst, main, sizing);
  for (const cid of childIds(b.shape(pageId, inst.id as Uuid))) {
    const child = b.shape(pageId, cid);
    if (!child) continue;
    // Penpot `get-flex-child-main`: the near main's child, looked up inside
    // that main only. A swapped copy's `shapeRef` names its own component's
    // main (often on the same page): its flex-item attrs come from the slot's
    // occupant, never from that other main (a switched "fill" sparkline
    // would get the variant main's "fix").
    const slot = getSwapSlot(child);
    const childMain =
      (child.shapeRef ? componentShapeById(mainCC, child.shapeRef as Uuid) : undefined) ??
      (slot ? componentShapeById(mainCC, slot) : undefined);
    if (childMain) propagate(ctx, child, childMain, LAYOUT_CHILD_ATTRS);
  }
}

/** Penpot `add-shape-to-instance`. */
function addShapeToInstance(
  ctx: SyncCtx,
  cm: ShapeRecord,
  index: number,
  mainCC: ComponentContainer,
  parentInst: ShapeRecord,
): void {
  const { b, pageId } = ctx;
  const order: Uuid[] = [];
  const walk = (id: Uuid) => {
    order.push(id);
    for (const c of childIds(mainCC.objects[id])) walk(c);
  };
  walk(cm.id as Uuid);
  const ids = new Map<Uuid, Uuid>(order.map((id) => [id, randomUUID() as Uuid]));
  const created = new Map<Uuid, ShapeRecord>();
  const setRemote = ctx.reset && !ctx.initialRoot && !b.v221;
  order.forEach((mid, i) => {
    const src = mainCC.objects[mid]!;
    const n = reposition(ctx, src);
    n.id = ids.get(mid)!;
    n.shapeRef = mid;
    delete n.touched;
    if (setRemote) n.remoteSynced = true;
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

/** Penpot `remove-shape`. */
function removeShape(ctx: SyncCtx, ci: ShapeRecord): void {
  const { b, pageId } = ctx;
  const objects = b.objects(pageId);
  const groups = groupParents(objects, ci.id as Uuid);
  const ids = [ci.id as Uuid, ...getChildrenIds(objects, ci.id as Uuid)].reverse();
  for (const id of ids) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups });
}

/** Penpot `match-swap-slot?` (never during a reset). */
function matchSwapSlot(
  ctx: SyncCtx,
  cm: ShapeRecord,
  mainCC: ComponentContainer,
  ci: ShapeRecord,
): boolean {
  if (ctx.reset) return false;
  if (hasSwapGroup(ci)) return ci.shapeRef === cm.id;
  const slotInst = findSwapSlot(ctx.libs, ctx.b.objects(ctx.pageId), ci);
  if (!slotInst) return false;
  const slotMain = findSwapSlot(ctx.libs, mainCC.objects, cm);
  return slotMain === slotInst || cm.id === slotInst;
}

const NO_FLIP: Flips = [false, false];
const anyFlip = (f: Flips) => f[0] || f[1];

/** The layers under a copy's layer that overrides its flip and not its geometry (2.21), itself included. */
function withOwnFlip(
  ctx: SyncCtx,
  main: ShapeRecord,
  before: ShapeRecord,
  now: ShapeRecord,
): SyncCtx {
  const was = mainBefore(ctx, main);
  const flips = flipDifference(flipsOf(now), expectedFlips(ctx, main));
  const flipsBefore = was ? flipDifference(flipsOf(before), expectedFlips(ctx, was, true)) : flips;
  if (!anyFlip(flips) && !anyFlip(flipsBefore)) return ctx;
  const turn: Turn = {
    now: mirrorOf(reposition(ctx, main), flips),
    before: mirrorOf(was ? reposition(ctx, was, true) : main, flipsBefore),
    flips,
    flipsBefore,
  };
  return { ...ctx, turns: [...ctx.turns, turn] };
}

/** What a mirror of a layer changes in it. */
const MIRRORED_ATTRS = [
  'selrect',
  'points',
  'x',
  'y',
  'transform',
  'transformInverse',
  'rotation',
  'flipX',
  'flipY',
  'positionData',
];

/**
 * A copy's layer that overrides its geometry and not its flip (2.21) takes the
 * main's flip in place; the layers under it keep to its corner, as they keep
 * to the main's.
 */
function takeFlip(ctx: SyncCtx, main: ShapeRecord, before: ShapeRecord): SyncCtx {
  const { b, pageId } = ctx;
  const id = before.id as Uuid;
  const cur = b.shape(pageId, id)!;
  const flips = expectedFlips(ctx, main);
  const diff = ownTurnDifference(flipDifference(flipsOf(cur), flips));
  if (anyFlip(diff)) {
    const next = mirrored(cur, diff);
    const attrs = cur.type === 'path' ? [...MIRRORED_ATTRS, 'content'] : MIRRORED_ATTRS;
    b.setAttrs(pageId, id, Object.fromEntries(attrs.map((k) => [k, next[k]])), {
      ignoreTouched: true,
    });
  }
  if (!anyFlip(flips)) return ctx;
  const corner = (from: ShapeRecord, to: ShapeRecord): Matrix => {
    const [p, q] = [from, to].map(
      (x) => (x.points as unknown as Array<{ x: number; y: number }>)[0]!,
    );
    return translate(q!.x - p!.x, q!.y - p!.y);
  };
  const was = mainBefore(ctx, main);
  const turn: Turn = {
    now: corner(reposition(ctx, main), b.shape(pageId, id)!),
    before: was ? corner(reposition(ctx, was, true), before) : translate(0, 0),
    flips: NO_FLIP,
    flipsBefore: NO_FLIP,
  };
  return { ...ctx, turns: [...ctx.turns, turn] };
}

const sameSize = (a: ShapeRecord, b: ShapeRecord): boolean =>
  closeNum(sizeOf(a).width, sizeOf(b).width) && closeNum(sizeOf(a).height, sizeOf(b).height);

/** How far `at` is from where its main goes. */
const apart = (at: ShapeRecord, placed: ShapeRecord) => {
  const [p, q] = [selrectXY(placed), selrectXY(at)];
  return { x: q.x - p.x, y: q.y - p.y };
};

/**
 * How far the layout of the copy moved `group`: its box also follows what the
 * copy did to a layer in it, so one that keeps to its main tells.
 */
function groupShift(
  ctx: SyncCtx,
  group: ShapeRecord,
  mains: Objects,
): { x: number; y: number } | undefined {
  for (const id of childIds(group)) {
    const s = ctx.b.shape(ctx.pageId, id);
    const main = s?.shapeRef ? mains[s.shapeRef as Uuid] : undefined;
    const was = main && mainBefore(ctx, main);
    if (!s || !was || hasSwapGroup(s) || touchedOf(s).includes('geometry-group')) continue;
    const shift =
      s.type === 'group' || s.type === 'bool'
        ? groupShift(ctx, s, mains)
        : apart(s, reposition(ctx, was, true));
    if (shift) return shift;
  }
  return undefined;
}

/** The layers under one that is not where its main puts it (`before`: was not), as far from theirs. */
function shifted(
  ctx: SyncCtx,
  main: ShapeRecord,
  before: ShapeRecord,
  after: ShapeRecord,
  mains: Objects,
): SyncCtx {
  const was = mainBefore(ctx, main);
  let now = apart(after, reposition(ctx, main));
  let then = was ? apart(before, reposition(ctx, was, true)) : now;
  if (after.type === 'group' || after.type === 'bool')
    now = then = groupShift(ctx, after, mains) ?? { x: 0, y: 0 };
  if ([now.x, now.y, then.x, then.y].every((v) => closeNum(v, 0))) return ctx;
  const turn: Turn = {
    now: translate(now.x, now.y),
    before: translate(then.x, then.y),
    flips: NO_FLIP,
    flipsBefore: NO_FLIP,
  };
  return { ...ctx, turns: [...ctx.turns, turn] };
}

/**
 * Penpot `generate-sync-shape-direct-recursive`. `parentChange`: the parent
 * of `inst` before and after this sync (absent for the head).
 */
function syncRec(
  above: SyncCtx,
  inst: ShapeRecord,
  mainShape: ShapeRecord,
  mainContainer: ComponentContainer,
  parentChange?: readonly [ShapeRecord, ShapeRecord],
): void {
  const { b, pageId } = above;
  const omit = !above.reset;
  const before = structuredClone(inst);
  const geometryKept = omit && touchedOf(inst).includes('geometry-group');
  const ownFlip = b.v221 && omit && touchedOf(inst).includes('flip-group');
  const isRoot = inst.id === above.rootInst.id;
  let ctx = above;
  let main = mainShape;
  let mainCC = mainContainer;
  /** From here on `main` is the one that `like` shows, as large and as turned. */
  const takePlace = (like: ShapeRecord) => {
    const authored = authoredConstraints(b.objects(pageId), before);
    const was = mainBefore(ctx, main);
    const objects = sizedLike(
      mainCC.objects,
      main,
      sizeOf(like),
      authored,
      // the mains are already as big as the layer above shows them
      contentFactor(like, main) / above.content,
    );
    main = objects[main.id as Uuid]!;
    mainCC = { ...mainCC, objects };
    ctx = { ...ctx, frame: frameOn(like, main), turns: [] };
    if (!was) return;
    ctx.before = sizedLike(
      ctx.before!,
      was,
      sizeOf(before),
      authored,
      contentFactor(before, was) / above.contentBefore,
    );
    ctx.frameBefore = frameOn(before, ctx.before[was.id as Uuid]!);
  };
  const boundSize =
    b.v221 &&
    omit &&
    !geometryKept &&
    !isRoot &&
    constraintKept(inst, main, b.shape(pageId, inst.parentId as Uuid));
  if (boundSize) {
    if (parentChange)
      followParent(b, pageId, inst.id as Uuid, parentChange[0], parentChange[1], {
        subtree: false,
      });
    const cur = structuredClone(b.shape(pageId, inst.id as Uuid)!);
    const flips = ownTurnDifference(flipDifference(flipsOf(cur), expectedFlips(ctx, main)));
    takePlace(ownFlip ? cur : mirrored(cur, flips));
  } else if (ownFlip && !geometryKept && !isRoot) {
    // its flip is on top of its parent's
    if (parentChange && anyFlip(flipDifference(flipsOf(parentChange[0]), flipsOf(parentChange[1]))))
      followParent(b, pageId, inst.id as Uuid, parentChange[0], parentChange[1], {
        subtree: false,
      });
    ctx = withOwnFlip(above, main, before, b.shape(pageId, inst.id as Uuid)!);
  }
  if (b.v221 && geometryKept) {
    const was = mainBefore(ctx, main);
    const content = contentFactor(before, main);
    ctx = { ...ctx, content, contentBefore: was ? contentFactor(before, was) : content };
  }
  updateAttrs(ctx, b.shape(pageId, inst.id as Uuid)!, main);
  // A kept geometry override follows what the sync does to its parent:
  // the layout pass later moves that parent back (a copy filling a narrower
  // board, re-synced to its main's place and size) and the shape with it, so
  // without this every sync pushed it away by the gap between copy and main
  // (Penpot `follow-parent-modifiers`; trial r5: a reshaped sparkline path
  // cropped again by each theme switch).
  if (geometryKept && parentChange) {
    followParent(b, pageId, inst.id as Uuid, parentChange[0], parentChange[1], { subtree: false });
  }
  if (b.v221 && geometryKept && !ownFlip && !(isRoot && isSwapped(inst)))
    ctx = takeFlip(ctx, main, before);
  const after = structuredClone(b.shape(pageId, inst.id as Uuid)!);
  if (b.v221 && geometryKept) takePlace(after);
  else if (omit && !geometryKept && !boundSize && !isRoot) {
    // The layout of the copy may have moved or resized this layer, which takes
    // nothing when its main did not change: what it holds goes where it is.
    const was = mainBefore(ctx, main);
    const resized =
      !sameSize(after, reposition(ctx, main)) ||
      (!!was && !sameSize(before, reposition(ctx, was, true)));
    if (inst.type === 'frame' && resized) takePlace(after);
    else ctx = shifted(ctx, main, before, after, mainCC.objects);
  }
  // Where the sync leaves `inst` relative to where the main puts it.
  const mainAt = selrectXY(reposition(ctx, main));
  const gap = { x: selrectXY(after).x - mainAt.x, y: selrectXY(after).y - mainAt.y };
  if (hasLayout(main) === 'flex')
    flexChildAttrs(ctx, b.shape(pageId, inst.id as Uuid)!, main, mainCC);
  if (ctx.reset) {
    const cur = b.shape(pageId, inst.id as Uuid)!;
    const ops: ObjOperation[] = [];
    if (touchedOf(cur).length) ops.push({ type: 'set-touched', touched: null });
    const want = ctx.initialRoot || b.v221 ? null : true;
    if ((cur.remoteSynced ?? null) !== want)
      ops.push({ type: 'set-remote-synced', remoteSynced: want });
    b.ops(pageId, inst.id as Uuid, ops);
  }
  const shapesTouched = omit && touchedOf(before).includes('shapes-group');

  // compare-children
  let ci = childIds(b.shape(pageId, inst.id as Uuid))
    .map((id) => b.shape(pageId, id))
    .filter((x): x is ShapeRecord => !!x);
  let cmList = childIds(main)
    .map((id) => mainCC.objects[id])
    .filter((x): x is ShapeRecord => !!x);
  const mainOrder = [...cmList];
  // a reset un-swaps: the swapped child is its position's copy again
  const isMainOf = (m: ShapeRecord, a: ShapeRecord) =>
    a.shapeRef === m.id && !(omit && hasSwapGroup(a) && isInstanceHead(m));
  const matches = (m: ShapeRecord, a: ShapeRecord) =>
    isMainOf(m, a) || matchSwapSlot(ctx, m, mainCC, a);
  const both = (a: ShapeRecord, m: ShapeRecord) => {
    syncRec(ctx, b.shape(pageId, a.id as Uuid)!, m, mainCC, [before, after]);
  };
  // A swapped child (its own component's copy, synced on its own) follows
  // its parent and, unless moved by the user, goes to the place of the
  // slot's occupant in the main (Penpot `generate-follow-parent`).
  const swapped = (a: ShapeRecord, m: ShapeRecord) => {
    const cur = b.shape(pageId, a.id as Uuid)!;
    const moved = touchedOf(cur).includes('geometry-group');
    followParent(b, pageId, cur.id as Uuid, before, after, {
      subtree: true,
      ...(moved
        ? {}
        : {
            delta: (f: ShapeRecord) => {
              const at = selrectXY(reposition(ctx, m));
              return { x: at.x + gap.x - selrectXY(f).x, y: at.y + gap.y - selrectXY(f).y };
            },
          }),
    });
    if (b.v221) takeConstraints(b, pageId, cur.id as Uuid, m);
  };
  const onlyMain = (m: ShapeRecord) => {
    if (!shapesTouched)
      addShapeToInstance(ctx, m, mainOrder.indexOf(m), mainCC, b.shape(pageId, inst.id as Uuid)!);
  };
  const onlyInst = (a: ShapeRecord) => {
    if (!shapesTouched) removeShape(ctx, a);
  };
  const moved = (a: ShapeRecord, m: ShapeRecord) => {
    if (shapesTouched) return;
    b.emit({
      type: 'mov-objects',
      pageId,
      parentId: a.parentId,
      shapes: [a.id],
      index: mainOrder.indexOf(m),
      ignoreTouched: true,
      allowAlteringCopies: true,
    });
  };
  for (;;) {
    const a = ci[0];
    const m = cmList[0];
    if (!a && !m) break;
    if (!a) {
      for (const mm of cmList) onlyMain(mm);
      break;
    }
    if (!m) {
      for (const aa of ci) onlyInst(aa);
      break;
    }
    if (matches(m, a)) {
      if (isMainOf(m, a)) both(a, m);
      else if (omit) swapped(a, m);
      ci = ci.slice(1);
      cmList = cmList.slice(1);
      continue;
    }
    const a2 = ci.find((x) => matches(m, x));
    const m2 = cmList.find((x) => matches(x, a));
    if (!a2) {
      onlyMain(m);
      cmList = cmList.slice(1);
    } else if (!m2) {
      onlyInst(a);
      ci = ci.slice(1);
    } else {
      // Penpot calls `is-main-of?` with the arguments swapped here, so a
      // reordered child is moved but not synced in this pass.
      moved(a2, m);
      ci = ci.filter((x) => x.id !== a2.id);
      cmList = cmList.slice(1);
    }
  }

  // grid cells (update-grid-copy-attrs): main cells remapped to the copy's children
  if (hasLayout(main) === 'grid' && !(omit && touchedOf(before).includes('layout-grid-cells'))) {
    const now = b.shape(pageId, inst.id as Uuid)!;
    const byRef = new Map(childIds(now).map((id) => [b.shape(pageId, id)?.shapeRef as Uuid, id]));
    const cells = (main['layoutGridCells'] ?? {}) as Record<string, Rec>;
    const remapped: Record<string, Rec> = {};
    for (const [k, cell] of Object.entries(cells)) {
      remapped[k] = {
        ...cell,
        shapes: ((cell['shapes'] as Uuid[] | undefined) ?? []).map((s) => byRef.get(s) ?? s),
      };
    }
    b.setAttrs(pageId, inst.id as Uuid, { layoutGridCells: remapped }, { ignoreTouched: true });
  }
}

/**
 * Sync one copy head from its main. `reset` = Penpot's "reset overrides"
 * (touched groups ignored and cleared); otherwise a normal sync that keeps
 * the copy's overrides. Returns false when the main cannot be found.
 */
export function syncShapeDirect(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  reset: boolean,
  /** Sync against a deleted component's stored shapes too (Penpot's library sync does). */
  includeDeleted = false,
  /** The file before the write (in-file sync): copy texts follow only a main text that changed. */
  before?: ReplicaFile,
): boolean {
  const objects = b.objects(pageId);
  const inst = objects[headId];
  if (!inst || !inCopy(inst) || !isInstanceHead(inst)) return false;
  const found = (reset ? findRefShape : findContentRef)(libs, objects, inst, includeDeleted);
  if (!found) return false;
  const inSize = (main: ShapeRecord, mains: Objects): Objects => {
    if (!b.v221 || reset || touchedOf(inst).includes('geometry-group')) return mains;
    const size = constraintSize(inst, main, objects[inst.parentId as Uuid]);
    return size ? sizedLike(mains, main, size, authoredConstraints(objects, inst)) : mains;
  };
  const mains = inSize(found.shape, found.container.objects);
  const ref = {
    shape: mains[found.shape.id as Uuid]!,
    container: { ...found.container, objects: mains },
  };
  const frameFor = (main: ShapeRecord, mains: Objects) =>
    b.v221
      ? frameInParent(inst, main, objects[inst.parentId as Uuid], mains[main.parentId as Uuid])
      : frameOf(inst, main, false);
  const ctx: SyncCtx = {
    b,
    pageId,
    libs,
    rootInst: inst,
    rootMain: ref.shape,
    initialRoot: inst.componentRoot === true,
    reset,
    frame: reset
      ? resetFrame(
          inst,
          ref.shape,
          inst.componentRoot === true ? undefined : objects[inst.parentId as Uuid],
          inst.componentRoot === true
            ? undefined
            : ref.container.objects[ref.shape.parentId as Uuid],
        )
      : frameFor(ref.shape, ref.container.objects),
    turns: [],
    content: 1,
    contentBefore: 1,
  };
  const mainPage = ref.container.pageId;
  if (before && mainPage && ref.container.file.id === before.id) {
    const objects = before.data.pagesIndex[mainPage]?.objects as unknown as Objects | undefined;
    if (objects) ctx.before = objects;
    const root = objects?.[ref.shape.id as Uuid];
    if (root) {
      ctx.before = inSize(root, objects!);
      ctx.frameBefore = frameFor(ctx.before[root.id as Uuid]!, objects!);
    }
  }
  syncRec(ctx, inst, ref.shape, ref.container);
  return true;
}

/** Penpot `generate-reset-component`: reset, and un-swap a swapped head by resetting its parent copy. */
export function resetInto(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  depth = 0,
): void {
  const inst = b.objects(pageId)[headId];
  if (!inst) throw new ComponentError(`shape ${headId} not found`);
  if (!inCopy(inst) || !isInstanceHead(inst)) {
    throw new ComponentError(`"${String(inst.name)}" is not the root of a component copy`);
  }
  const slot = getSwapSlot(inst);
  if (!syncShapeDirect(b, libs, pageId, headId, true)) {
    throw new ComponentError(
      `the main of "${String(inst.name)}" was not found (component deleted, or its library not passed / not linked)`,
    );
  }
  if (slot && depth < 8) {
    const parent = b.objects(pageId)[inst.parentId as Uuid];
    const head = parent ? componentShape(b.objects(pageId), parent.id as Uuid) : undefined;
    if (head) resetInto(b, libs, pageId, head.id as Uuid, depth + 1);
  }
}

// ---------------------------------------------------------------------------
// Which mains a change touches (Penpot `components-changed`)
// ---------------------------------------------------------------------------

const COMPONENT_ATTRS = new Set([
  ...Object.keys(SYNC_ATTRS),
  'shapeRef',
  'appliedTokens',
  'componentId',
  'componentFile',
  'componentRoot',
]);

function mainsAbove(objects: Objects, ids: Iterable<Uuid>): Set<Uuid> {
  const out = new Set<Uuid>();
  for (const id of ids) {
    for (const x of [id, ...getParentIds(objects, id)]) {
      const s = objects[x];
      if (s && isMainInstance(s) && s.componentId) out.add(s.componentId as Uuid);
    }
  }
  return out;
}

/** Component ids whose main `change` modifies, read on the state before it. */
function componentsChanged(file: ReplicaFile, change: Change): Set<Uuid> {
  const c = change as unknown as Rec;
  const pageId = c['pageId'] as Uuid | undefined;
  if (!pageId) return new Set();
  const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Objects;
  switch (c['type']) {
    case 'mod-obj': {
      const ops = (c['operations'] as Rec[]) ?? [];
      const sync = ops.some(
        (op) =>
          (op['type'] === 'set' && COMPONENT_ATTRS.has(toCamel(String(op['attr'])))) ||
          (op['type'] === 'assign' &&
            Object.keys((op['value'] as Rec) ?? {}).some((k) => COMPONENT_ATTRS.has(toCamel(k)))),
      );
      return sync ? mainsAbove(objects, [c['id'] as Uuid]) : new Set();
    }
    case 'mov-objects': {
      const out = mainsAbove(objects, [c['parentId'] as Uuid]);
      for (const id of (c['shapes'] as Uuid[]) ?? []) {
        for (const x of mainsAbove(objects, getParentIds(objects, id))) out.add(x);
      }
      return out;
    }
    case 'add-obj':
      return mainsAbove(objects, [(c['parentId'] ?? c['frameId']) as Uuid]);
    case 'del-obj':
      return mainsAbove(objects, [c['id'] as Uuid]);
    default:
      return new Set();
  }
}

/**
 * Penpot `propagated-copy-deletions`: deleting a shape out of a main that
 * survives deletes the shapes that copy it (in every page), transitively.
 */
function propagatedDeletions(
  file: ReplicaFile,
  change: Change,
  batch: ReadonlySet<string> = new Set(),
  /** Ids the same write adds again: a swap keeps the id, and in 2.21 what copies it too. */
  readded: ReadonlySet<string> = new Set(),
): Array<{ pageId: Uuid; id: Uuid }> {
  const c = change as unknown as Rec;
  if (c['type'] !== 'del-obj' || !c['pageId']) return [];
  const pageId = c['pageId'] as Uuid;
  const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Objects;
  const id = c['id'] as Uuid;
  if (!objects[id]) return [];
  const deleted = new Set<Uuid>([id, ...getChildrenIds(objects, id)]);
  // A main the same write deletes too does not survive (the editor deletes
  // a selection at once; an undo deletes children before their parent).
  const mutilates = (x: Uuid) =>
    getParentIds(objects, x).some(
      (p) =>
        p !== ROOT_ID &&
        isMainInstance(objects[p]) &&
        !deleted.has(p) &&
        !batch.has(`${pageId}|${p}`),
    );
  let dangling = [...deleted].filter(mutilates);
  if (!dangling.length) return [];
  const v221 = isPenpot221File(file);
  const refIndex = new Map<Uuid, Array<{ pageId: Uuid; id: Uuid }>>();
  for (const pid of file.data.pages) {
    for (const s of Object.values(
      (file.data.pagesIndex[pid]?.objects ?? {}) as unknown as Objects,
    )) {
      if (s.shapeRef) {
        if (v221 && readded.has(s.shapeRef as string)) continue;
        const list = refIndex.get(s.shapeRef as Uuid) ?? [];
        list.push({ pageId: pid, id: s.id as Uuid });
        refIndex.set(s.shapeRef as Uuid, list);
      }
    }
  }
  const scheduled = new Set<Uuid>(deleted);
  const roots: Array<{ pageId: Uuid; id: Uuid }> = [];
  while (dangling.length) {
    const hits = dangling.flatMap((d) => refIndex.get(d) ?? []).filter((h) => !scheduled.has(h.id));
    const sub = (h: { pageId: Uuid; id: Uuid }) =>
      getChildrenIds(file.data.pagesIndex[h.pageId]!.objects as unknown as Objects, h.id);
    const nested = new Set(hits.flatMap(sub));
    const tops = hits.filter((h) => !nested.has(h.id));
    const next: Uuid[] = [];
    for (const h of tops) {
      if (roots.some((r) => r.id === h.id)) continue;
      roots.push(h);
      for (const x of [h.id, ...sub(h)]) {
        scheduled.add(x);
        next.push(x);
      }
    }
    dangling = next;
  }
  return roots;
}

// ---------------------------------------------------------------------------
// The sync pass over a whole write
// ---------------------------------------------------------------------------

export interface SyncedCopy {
  pageId: Uuid;
  /** Copy head that was synced. */
  copyId: Uuid;
  componentId: Uuid;
  /** Attributes set on the copy subtree, plus `+children` / `-children` / `order`. */
  attrs: string[];
}

export interface ComponentSyncResult {
  /** The input changes, with the propagated deletions and the sync changes after them. */
  changes: Change[];
  /** Only what the sync added. */
  added: Change[];
  copies: SyncedCopy[];
  /** Components whose copies were synced (names), in order. */
  components: Array<{ id: Uuid; name: string }>;
  warnings: string[];
}

export function attrsOf(changes: readonly Change[]): string[] {
  const out = new Set<string>();
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] === 'mod-obj') {
      for (const op of c['operations'] as Rec[])
        if (op['type'] === 'set') out.add(String(op['attr']));
    } else if (c['type'] === 'add-obj') out.add('+children');
    else if (c['type'] === 'del-obj') out.add('-children');
    else if (c['type'] === 'mov-objects') out.add('order');
  }
  out.delete('positionData');
  return [...out];
}

/** Cheap pre-check: does any change target or land under a component main? */
function mayTouchMains(file: ReplicaFile, changes: readonly Change[]): boolean {
  for (const c of changes as unknown as Rec[]) {
    const objects = (file.data.pagesIndex[c['pageId'] as Uuid]?.objects ??
      {}) as unknown as Objects;
    const ids = [c['id'], c['parentId'], ...(((c['shapes'] as unknown[]) ?? []) as unknown[])];
    for (const id of ids) {
      if (typeof id !== 'string' || !objects[id]) continue;
      if ([id, ...getParentIds(objects, id as Uuid)].some((x) => isMainInstance(objects[x])))
        return true;
    }
  }
  return false;
}

/**
 * Add to `changes` what the editor would add after them: deletions
 * propagated to copies and the sync of every copy (in this file) of every
 * main they touch, cascading through copies nested in other mains.
 * Copies in other files are left alone (Penpot syncs them when the library
 * update is accepted there).
 */
export function withComponentSync(
  file: ReplicaFile,
  changes: readonly Change[],
  libraries: Libraries = [],
): ComponentSyncResult {
  if (!mayTouchMains(file, changes)) {
    return { changes: [...changes], added: [], copies: [], components: [], warnings: [] };
  }
  const b = new PlanBuilder(file);
  const libs = libraryMap(b.scratch, libraries);
  const queue: Uuid[] = [];
  const enqueue = (ids: Set<Uuid>) => {
    for (const id of ids) {
      const comp = getComponent(b.scratch, id);
      if (comp && !queue.includes(id)) queue.push(id);
    }
  };
  // Every change (ours and the sync's) is checked, on the state before it,
  // for mains it modifies: a sync that changes a copy nested in another main
  // makes that main's copies sync next (the editor's cascade of commits).
  b.beforeEmit = (c, state) => enqueue(componentsChanged(state, c));
  const inputs = new Set<Change>(changes);
  const batch = new Set<string>();
  const readded = new Set<string>();
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] === 'del-obj') batch.add(`${String(c['pageId'])}|${String(c['id'])}`);
    else if (c['type'] === 'add-obj') readded.add(String(c['id']));
  }
  for (const c of changes) {
    const extra = propagatedDeletions(b.scratch, c, batch, readded);
    b.emit(c);
    for (const d of extra) {
      if (!b.objects(d.pageId)[d.id]) continue;
      b.emit({ type: 'del-obj', pageId: d.pageId, id: d.id, ignoreTouched: true });
    }
  }
  const copies: SyncedCopy[] = [];
  const components: Array<{ id: Uuid; name: string }> = [];
  const runs = new Map<Uuid, number>();
  while (queue.length) {
    const compId = queue.shift()!;
    const n = (runs.get(compId) ?? 0) + 1;
    runs.set(compId, n);
    if (n > 8) {
      b.warn(`component sync stopped: "${compId}" kept changing (cycle?)`);
      break;
    }
    const comp = getComponent(b.scratch, compId);
    if (!comp) continue;
    let synced = 0;
    for (const pageId of b.scratch.data.pages) {
      const objects = b.objects(pageId);
      const heads = Object.values(objects)
        .filter((s) => s.componentId === compId && s.componentFile === file.id && inCopy(s))
        .map((s) => ({ id: s.id as Uuid, depth: getParentIds(objects, s.id as Uuid).length }))
        .sort((x, y) => y.depth - x.depth);
      for (const { id } of heads) {
        const head = b.objects(pageId)[id];
        if (!head) continue;
        const ref = findContentRef(libs, b.objects(pageId), head, false);
        if (!ref || ref.container.component.id !== compId) continue; // not a direct copy
        const start = b.changes.length;
        syncShapeDirect(b, libs, pageId, id, false, false, file);
        const added = b.changes.slice(start);
        if (!added.length) continue;
        synced++;
        copies.push({ pageId, copyId: id, componentId: compId, attrs: attrsOf(added) });
      }
    }
    if (synced && !components.some((c) => c.id === compId)) {
      components.push({ id: compId, name: componentFullName(comp) });
    }
  }
  return {
    changes: b.changes,
    added: b.changes.filter((c) => !inputs.has(c)),
    copies,
    components,
    warnings: [...b.warnings],
  };
}

/**
 * A plan with the component sync folded in: changes extended, inverse /
 * preconditions / diff recomputed, the synced copies reported one entry
 * per copy (`modified`, attrs `synced from "<component>"`, …).
 */
export function syncPlan(file: ReplicaFile, plan: WritePlan, libraries: Libraries = []): WritePlan {
  const res = withComponentSync(file, plan.changes, libraries);
  if (!res.added.length) return plan;
  const b = new PlanBuilder(file);
  b.emit(...res.changes);
  const base = b.finish();
  return {
    ...plan,
    changes: res.changes,
    inverse: base.inverse,
    preconditions: [...plan.preconditions, ...preconditionsFor(file, res.added)],
    diff: [...plan.diff, ...syncDiff(b.scratch, res)],
    warnings: [...plan.warnings, ...res.warnings.filter((w) => !plan.warnings.includes(w))],
    componentSync: { copies: res.copies.length, components: res.components.map((c) => c.name) },
  };
}

/**
 * The diff of a plan that syncs copies itself (`WritePlan.copySync`): the
 * entries of layers inside those copies become one entry per copy head,
 * their attrs folded into it.
 */
export function ownSyncDiff(
  pre: ReplicaFile,
  post: ReplicaFile,
  own: WritePlan['copySync'],
  diff: DiffEntry[],
): DiffEntry[] {
  if (!own?.copies.length) return diff;
  const owner = new Map<string, number>();
  own.copies.forEach((c, i) => {
    for (const f of [post, pre]) {
      const objects = (f.data.pagesIndex[c.pageId]?.objects ?? {}) as unknown as Objects;
      if (!objects[c.copyId]) continue;
      for (const id of [c.copyId, ...getChildrenIds(objects, c.copyId)])
        if (!owner.has(id)) owner.set(id, i);
    }
  });
  const extra = own.copies.map(() => new Set<string>());
  const kept: DiffEntry[] = [];
  for (const d of diff) {
    const i = owner.get(d.id);
    // a layer the sync created or deleted in a copy stays its own entry (the counts say it)
    if (i === undefined || d.kind !== 'modified') kept.push(d);
    else for (const a of d.attrs ?? []) if (a !== 'positionData') extra[i]!.add(a);
  }
  const copies = own.copies.map((c, i) => ({
    ...c,
    attrs: [...new Set([...c.attrs, ...extra[i]!])],
  }));
  return [...kept, ...syncDiff(post, { copies, components: own.components })];
}

/** One diff entry per synced copy. */
export function syncDiff(
  post: ReplicaFile,
  res: Pick<ComponentSyncResult, 'copies' | 'components'>,
): DiffEntry[] {
  const names = new Map(res.components.map((c) => [c.id, c.name]));
  return res.copies.map((c) => {
    const objects = (post.data.pagesIndex[c.pageId]?.objects ?? {}) as unknown as Objects;
    return {
      kind: 'modified' as const,
      id: c.copyId,
      name: String(objects[c.copyId]?.name ?? c.copyId),
      path: objects[c.copyId] ? layerPath(objects, c.copyId) : '',
      attrs: [`synced from "${names.get(c.componentId) ?? c.componentId}"`, ...c.attrs],
    };
  });
}

// ---------------------------------------------------------------------------
// touch-component: the main's `modifiedAt`
// ---------------------------------------------------------------------------

/** Attributes a translation of a whole main changes (and nothing else). */
const MOVE_ATTRS = new Set([
  'x',
  'y',
  'selrect',
  'points',
  'positionData',
  'transform',
  'transformInverse',
]);

/**
 * The changes only translate a main as a whole (its root moved, its layers
 * along by the same offset): the editor's commit is `translation?` and
 * sends no `touch-component`; copies have nothing to take. The backend
 * still stamps the component (`process-touched-change`: a geometry set on a
 * main's shape without `ignore-geometry`), as it does for the editor.
 */
function movesMainRigidly(
  file: ReplicaFile,
  comp: ComponentRecord,
  by: readonly Change[],
): boolean {
  const pageId = comp.mainInstancePage as Uuid | undefined;
  const rootId = comp.mainInstanceId as Uuid | undefined;
  if (!pageId || !rootId) return false;
  const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Objects;
  let delta: [number, number] | undefined;
  let root = false;
  for (const c of by as unknown as Rec[]) {
    if (c['type'] !== 'mod-obj' || c['pageId'] !== pageId) return false;
    const ops = (c['operations'] as Rec[]) ?? [];
    if (!ops.every((op) => op['type'] === 'set' && MOVE_ATTRS.has(toCamel(String(op['attr'])))))
      return false;
    const before = objects[c['id'] as Uuid];
    const val = (k: string) => ops.find((op) => toCamel(String(op['attr'])) === k)?.['val'];
    if (!before) return false;
    // an axis the move left alone is not in the change
    const nx = val('x') ?? before['x'];
    const ny = val('y') ?? before['y'];
    if (typeof nx !== 'number' || typeof ny !== 'number') return false;
    const d: [number, number] = [nx - Number(before['x']), ny - Number(before['y'])];
    if (delta && (Math.abs(d[0] - delta[0]) > 1e-6 || Math.abs(d[1] - delta[1]) > 1e-6))
      return false;
    delta = d;
    if (c['id'] === rootId) root = true;
  }
  return root;
}

/**
 * Penpot `touch-component`: after any commit that changes a main (Penpot
 * `components-changed`), the editor sends `mod-component` with a new
 * `modifiedAt`. Only the library-update notice reads it: a consumer file
 * offers "update" when one of the library's components it uses was
 * modified after its last sync (`used-components-changed-since`). Without
 * it, a main edited here never shows that notice to the people using the
 * library.
 *
 * One `mod-component` per component whose main `changes` modify (read on
 * `file`, the state before them), to be sent before them: it carries the
 * fields Penpot's `mod-component` drops when absent (`annotation`,
 * `variantId`, `variantProperties`) as they are before the write, so a
 * later change of the same plan still sets its own. Components the plan
 * creates, deletes or restores are left out.
 */
export function touchComponents(
  file: ReplicaFile,
  changes: readonly Change[],
  now: Date = new Date(),
): Change[] {
  const ids = new Map<Uuid, Change[]>();
  const skip = new Set<Uuid>();
  for (const c of changes) {
    const r = c as unknown as Rec;
    if (
      r['type'] === 'add-component' ||
      r['type'] === 'del-component' ||
      r['type'] === 'restore-component' ||
      r['type'] === 'purge-component'
    )
      skip.add(r['id'] as Uuid);
    for (const id of componentsChanged(file, c)) {
      const list = ids.get(id) ?? [];
      list.push(c);
      ids.set(id, list);
    }
  }
  const out: Change[] = [];
  for (const [id, by] of ids) {
    if (skip.has(id)) continue;
    const comp = getComponent(file, id);
    if (!comp) continue;
    if (movesMainRigidly(file, comp, by)) continue;
    const touch: Rec = { type: 'mod-component', id, modifiedAt: now.toISOString() };
    if (comp.annotation !== undefined && comp.annotation !== null)
      touch['annotation'] = comp.annotation;
    if (comp.variantId) touch['variantId'] = comp.variantId;
    if (comp.variantProperties !== undefined && comp.variantProperties !== null)
      touch['variantProperties'] = structuredClone(comp.variantProperties);
    out.push(touch as unknown as Change);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Copy → main: generate-sync-shape-inverse ("Update main component")
// ---------------------------------------------------------------------------

/**
 * Penpot `generate-sync-shape-inverse` (logic/libraries.cljc), the editor's
 * "Update main component" (`update-component`): the copy's values (every
 * synced attribute and token binding, geometry relative to the roots, not
 * only what it overrode; from 2.21 only what it overrode, and where its layers
 * are: `withMainValues`) go into its main, layer by layer through
 * `shapeRef`; the copy's overrides are cleared (`touched` reset,
 * `remoteSynced` cleared, as Penpot does from a component root); a main
 * layer inside a nested copy takes the copy's overrides as its own (Penpot
 * `copy-touched?`). `executeWrite`'s component sync then brings the main's
 * other copies along.
 *
 * Structure goes up too (Penpot's inverse `compare-children`): a layer the
 * copy has and the main lacks is cloned into the main (`add-shape-to-main`),
 * a main layer the copy lacks is removed, a reordered one is moved (its own
 * values not pushed in that pass, as Penpot). Swap slots never match here,
 * so a swapped child goes up as a new layer in its slot's place.
 *
 * Same file only (a copy of a library's main: `planUpdateLibraryMain`,
 * refused here with how to send it). The copy must be a component root (a
 * nested copy pushes through the copy that contains it).
 */
export function planUpdateMain(
  file: ReplicaFile,
  copyHeadId: Uuid,
  /** The file's libraries. */
  libraries: readonly ReplicaFile[] = [],
): WritePlan & { componentId: Uuid; mainId: Uuid } {
  const { inst, pageId } = copyHead(file, copyHeadId);
  if (inst.componentFile && inst.componentFile !== file.id) {
    const lib = libraries.find((l) => l.id === inst.componentFile);
    const comp = lib ? getComponent(lib, inst.componentId as Uuid) : undefined;
    throw new ComponentError(
      `the main of component ${comp ? `"${componentFullName(comp)}"` : String(inst.componentId)} (copy "${String(inst.name)}") is in library ${lib ? `"${lib.name}" ` : ''}${String(inst.componentFile)}: send that update-main alone in its call (it writes the library, then this file)`,
    );
  }
  const b = new PlanBuilder(file);
  const r = inverseInto(b, b, file, inst, pageId, libraries);
  if (!b.changes.length) b.warn(`nothing to change: "${String(inst.name)}" already shows its main`);
  else b.warn(r.followNote);
  return { ...b.finish(r.guards), componentId: r.componentId, mainId: r.mainId };
}

/** The copy attributes update-main reads: what it pushes and how it matches layers. */
const COPY_GUARD_ATTRS = [
  ...new Set([
    ...UPDATABLE_ATTRS,
    'touched',
    'shapes',
    'shapeRef',
    'appliedTokens',
    'remoteSynced',
  ]),
];

/** What `planUpdateLibraryMain` writes: the library first, then the consumer. */
export interface UpdateLibraryMainPlan {
  /** The library's write: its main takes the copy's values. */
  library: WritePlan & { componentId: Uuid; mainId: Uuid };
  /** The consumer's write: the copy loses its overrides (it shows the main again once synced). */
  consumer: WritePlan;
  /**
   * Main layers the library's write removes though no swap in the copy
   * replaced them: usually layers the library gained and this file has not
   * pulled yet, so the caller asks before it writes.
   */
  unswapped: string[];
}

/**
 * update-main for a copy whose main is in a linked library (Penpot
 * `update-component`: the local changes, the copy's touched flags, commit to
 * the file; the rest to the library; then `sync-file` of that component).
 * Two plans for two writes, library first; the caller syncs the consumer's
 * copies of the component from the library once it is written.
 */
export function planUpdateLibraryMain(
  consumer: ReplicaFile,
  library: ReplicaFile,
  copyHeadId: Uuid,
  /** The other files either one may take components from. */
  libraries: readonly ReplicaFile[] = [],
): UpdateLibraryMainPlan {
  const { inst, pageId } = copyHead(consumer, copyHeadId);
  if (inst.componentFile !== library.id)
    throw new ComponentError(
      `the main of "${String(inst.name)}" is ${inst.componentFile && inst.componentFile !== consumer.id ? `in library ${String(inst.componentFile)}` : 'in this file'}, not in library ${library.id}`,
    );
  const lb = new PlanBuilder(library);
  const cb = new PlanBuilder(consumer);
  const r = inverseInto(lb, cb, library, inst, pageId, libraries);
  if (!lb.changes.length) {
    lb.warn(`nothing to change: "${String(inst.name)}" already shows its main`);
    return {
      library: { ...lb.finish(), componentId: r.componentId, mainId: r.mainId },
      consumer: { ...cb.finish(), changes: [], diff: [] } as WritePlan,
      unswapped: [],
    };
  }
  lb.warn(r.followNote);
  return {
    library: {
      ...withMainTokens(library, lb.finish(), [r.mainId]),
      componentId: r.componentId,
      mainId: r.mainId,
    },
    consumer: cb.finish(r.guards),
    unswapped: r.unswapped,
  };
}

function copyHead(file: ReplicaFile, copyHeadId: Uuid): { inst: ShapeRecord; pageId: Uuid } {
  const { pageId, shape: inst } = locateShape(file, copyHeadId);
  if (!inCopy(inst) || !isInstanceHead(inst) || isMainInstance(inst))
    throw new ComponentError(`"${String(inst.name)}" is not the root of a component copy`);
  if (inst.componentRoot !== true)
    throw new ComponentError(
      `"${String(inst.name)}" is a copy nested in another copy: update-main on the copy that contains it pushes its overrides into that component's main`,
    );
  return { inst, pageId };
}

/**
 * The inverse sync of copy `inst` (page `copyPage`, held by `cb`) into its
 * main in `file` (written by `b`).
 */
function inverseInto(
  b: PlanBuilder,
  cb: PlanBuilder,
  file: ReplicaFile,
  inst: ShapeRecord,
  pageId: Uuid,
  libraries: readonly ReplicaFile[],
): {
  componentId: Uuid;
  mainId: Uuid;
  guards: Precondition[];
  followNote: string;
  unswapped: string[];
} {
  const comp = getComponent(file, inst.componentId as Uuid);
  if (!comp)
    throw new ComponentError(`the component of "${String(inst.name)}" is deleted or missing`);
  const cc = componentContainer(file, comp);
  if (!cc.root || !cc.pageId)
    throw new ComponentError(`the main of "${comp.name}" is not on a page`);
  const ctx: SyncCtx = {
    b,
    pageId: cc.pageId,
    libs: libraryMap(file, b.v221 ? libraries : []),
    rootInst: cc.root,
    rootMain: inst,
    initialRoot: true,
    reset: true,
    toMain: true,
    newLayouts: new Set(),
    frame: { at: selrectXY(cc.root), flips: NO_FLIP },
    turns: [],
    content: 1,
    contentBefore: 1,
  };
  const notes: StructureNotes = {
    added: [],
    removed: [],
    unswapped: [],
    moved: [],
    movedTouched: [],
    left: [],
  };
  const read: Uuid[] = [];
  inverseRec(ctx, cb, pageId, inst, cc.root, notes, read);
  const full = componentFullName(comp);
  // the copy's own name renames the component, cleaned as Penpot does
  if (touchedOf(inst).includes('name-group')) {
    if (comp.variantId)
      notes.left.push(
        `its name "${String(inst.name)}" (a variant's name is its set's; the copy keeps it)`,
      );
    else {
      const clean = cleanPath(String(inst.name));
      const [path, name] = splitGroupName(clean);
      if (name !== comp.name || (path ?? '') !== (comp.path ?? '')) {
        b.emit(modComponent(comp, { name, path }));
        b.setAttrs(cc.pageId, cc.root.id as Uuid, { name: clean }, { ignoreTouched: true });
        b.warn(
          `update-main renames component "${full}" → "${clean}" (the copy's own name, as Penpot does); components rename puts another one`,
        );
      }
    }
  }
  const names = (xs: string[]) =>
    `${xs
      .slice(0, 6)
      .map((x) => JSON.stringify(x))
      .join(', ')}${xs.length > 6 ? ` and ${xs.length - 6} more` : ''}`;
  if (notes.added.length)
    b.warn(
      `update-main: added to the main of "${full}" (layers the copy has and the main had not): ${names(notes.added)}; its other copies get them too`,
    );
  if (notes.removed.length)
    b.warn(
      `update-main: removed from the main of "${full}" (layers the copy no longer has): ${names(notes.removed)}; its other copies lose them too`,
    );
  if (notes.moved.length)
    b.warn(`update-main: reordered in the main of "${full}" as in the copy: ${names(notes.moved)}`);
  if (notes.movedTouched.length)
    b.warn(
      `update-main: ${names(notes.movedTouched)} moved in the main but their own overrides are not pushed in this pass (as Penpot): update-main again pushes them`,
    );
  if (notes.left.length)
    b.warn(
      `update-main: not pushed into the main of "${full}": ${notes.left.slice(0, 6).join('; ')}${notes.left.length > 6 ? ` and ${notes.left.length - 6} more` : ''}`,
    );
  b.rootIds.push(cc.root.id as Uuid);
  return {
    componentId: comp.id,
    mainId: cc.root.id as Uuid,
    unswapped: notes.unswapped,
    // what update-main relies on: the copy's layers as read (another actor's
    // change to them since the read refuses the write, not pushed unseen)
    guards: capturePreconditions(cb.file, pageId, read, COPY_GUARD_ATTRS),
    followNote: `update-main: the main of "${full}" now has the values of copy ${String(inst.id)}; its other copies follow (their own overrides kept)`,
  };
}

/**
 * `cb` holds the copy: `ctx.b` itself when the main is in the same file, the
 * consumer's builder when the main is a library's (the copy's touched flags
 * are cleared there, the main written in the library).
 */
function inverseRec(
  ctx: SyncCtx,
  cb: PlanBuilder,
  copyPage: Uuid,
  inst: ShapeRecord,
  main: ShapeRecord,
  notes: StructureNotes,
  read: Uuid[],
): void {
  const { b } = ctx;
  const copyNow = cb.shape(copyPage, inst.id as Uuid)!;
  read.push(inst.id as Uuid);
  const mainNow = b.shape(ctx.pageId, main.id as Uuid)!;
  // origin = the copy, dest = the main (update-attrs with omit-touched? false)
  const from = b.v221 ? withMainValues(copyNow, mainNow) : copyNow;
  // a variant is named as its set: the copy keeps the name it has as its own
  const keepsName = inst.id === ctx.rootMain.id && mainNow['variantId'] !== undefined;
  if (b.v221 && copyNow['layout'] && !mainNow['layout']) ctx.newLayouts!.add(main.id as Uuid);
  updateAttrs(ctx, mainNow, keepsName ? { ...from, name: mainNow.name } : from);
  pushLayoutChildren(ctx, cb, copyPage, mainNow, copyNow);
  // change-touched: the copy loses its overrides, a nested main layer takes them
  const copyOps: ObjOperation[] = [];
  const kept = keepsName
    ? touchedOf(copyNow).filter((g) => g === 'name-group')
    : b.v221 && inst.id !== ctx.rootMain.id
      ? unpushedGroups(ctx, mainNow, copyNow)
      : [];
  const pushed = touchedOf(copyNow).filter((g) => !kept.includes(g));
  if (pushed.length) copyOps.push({ type: 'set-touched', touched: kept.length ? kept : null });
  if (copyNow.shapeRef && (copyNow.remoteSynced ?? null) !== null)
    copyOps.push({ type: 'set-remote-synced', remoteSynced: null });
  if (copyOps.length) cb.ops(copyPage, inst.id as Uuid, copyOps);
  if (mainNow.shapeRef) {
    const union = copyNow.remoteSynced ? [] : [...new Set([...touchedOf(mainNow), ...pushed])];
    if (union.sort().join('|') !== [...touchedOf(mainNow)].sort().join('|'))
      b.ops(ctx.pageId, main.id as Uuid, [
        { type: 'set-touched', touched: union.length ? union : null },
      ]);
  }
  // compare-children (inverse, reset: swap slots never match, so a swapped
  // child goes up as a new layer and its slot's occupant is removed)
  const kids = childIds(copyNow)
    .map((id) => cb.shape(copyPage, id))
    .filter((x): x is ShapeRecord => !!x);
  const mainKids = childIds(mainNow)
    .map((id) => b.shape(ctx.pageId, id))
    .filter((x): x is ShapeRecord => !!x);
  const isMainOf = (m: ShapeRecord, a: ShapeRecord) => a.shapeRef === m.id && !hasSwapGroup(a);
  // read before the main's children go: what a swapped child replaces there
  const replaced = new Map(
    kids.filter(hasSwapGroup).map((k) => {
      const m = mainKids.find((x) => x.id === k.shapeRef);
      return [k.id, m && { m, at: findRefShape(ctx.libs, b.objects(ctx.pageId), m) }];
    }),
  );
  const onlyInst = (a: ShapeRecord) => {
    const r = replaced.get(a.id);
    // it takes the id of the child it replaces, which must go first
    if (r && cm.includes(r.m)) {
      onlyMain(r.m);
      cm = cm.filter((x) => x !== r.m);
    }
    addShapeToMain(ctx, cb, copyPage, a, kids.indexOf(a), main.id as Uuid, notes, read, r);
  };
  const onlyMain = (m: ShapeRecord) => {
    notes.removed.push(String(m.name));
    const swapped = kids.some((k) => {
      if (hasSwapGroup(k)) return k.shapeRef === m.id;
      const slot = getSwapSlot(k);
      return !!slot && (slot === m.id || slot === findSwapSlot(ctx.libs, b.objects(ctx.pageId), m));
    });
    if (!swapped) notes.unswapped.push(String(m.name));
    removeShape(ctx, b.shape(ctx.pageId, m.id as Uuid)!);
  };
  let ci = [...kids];
  let cm = [...mainKids];
  for (;;) {
    const a = ci[0];
    const m = cm[0];
    if (!a && !m) break;
    if (!a) {
      for (const mm of cm) onlyMain(mm);
      break;
    }
    if (!m) {
      for (const aa of ci) onlyInst(aa);
      break;
    }
    if (isMainOf(m, a)) {
      inverseRec(ctx, cb, copyPage, a, m, notes, read);
      ci = ci.slice(1);
      cm = cm.slice(1);
      continue;
    }
    const a2 = ci.find((x) => isMainOf(m, x));
    const m2 = cm.find((x) => isMainOf(x, a));
    if (!a2) {
      onlyMain(m);
      cm = cm.slice(1);
    } else if (!m2) {
      onlyInst(a);
      ci = ci.slice(1);
    } else {
      // Penpot calls `is-main-of?` with its arguments swapped here: a
      // reordered child is moved, its own values are not pushed in this pass
      b.emit({
        type: 'mov-objects',
        pageId: ctx.pageId,
        parentId: main.id,
        shapes: [m2.id],
        index: kids.indexOf(a),
        ignoreTouched: true,
        allowAlteringCopies: true,
      });
      notes.moved.push(String(a.name));
      if (touchedOf(a).some((g) => g !== 'shapes-group')) notes.movedTouched.push(String(a.name));
      ci = ci.slice(1);
      cm = cm.filter((x) => x.id !== m2.id);
    }
  }
}

/** Groups that place a layer in its parent: a copy's own placement always goes up. */
const PLACEMENT_GROUPS: ReadonlySet<string> = new Set([
  'geometry-group',
  'flip-group',
  'constraints-group',
  ...LAYOUT_CHILD_ATTRS.map((a) => resolveSyncGroup('rect', a)!),
]);

/**
 * 2.21 `with-main-values`: the copy with its main's values in the groups it
 * does not override (its placement aside). It only shows those, maybe from an
 * older main or with this file's token values, so they are not pushed.
 */
function withMainValues(inst: ShapeRecord, main: ShapeRecord): ShapeRecord {
  const table = syncAttrs(true);
  const touched = touchedOf(inst);
  const out: Rec = { ...inst };
  const tokens = new Set<string>();
  for (const attr of Object.keys(table)) {
    const group = resolveSyncGroup(inst.type, attr, table);
    if (!group || touched.includes(group) || PLACEMENT_GROUPS.has(group)) continue;
    if (main[attr] === undefined) delete out[attr];
    else out[attr] = main[attr];
    for (const t of tokenAttrsOf(attr)) tokens.add(t);
  }
  if (inst.type === 'text') {
    const own = textOverrides(touched);
    if (touched.includes('content-group') && inst['content'] && main['content'])
      out['content'] = mergeOverrides(
        inst['content'] as unknown as Rec,
        main['content'] as unknown as Rec,
        own,
      );
    for (const t of Object.keys(TOKEN_TEXT_GROUPS)) {
      if (tokenStyles(t).some((g) => own.has(g))) tokens.delete(t);
      else tokens.add(t);
    }
    // glyphs laid out with the letters pushed, or none: measured again
    if (deepEqual(out['content'], main['content'])) delete out['positionData'];
    else
      out['positionData'] = deepEqual(out['content'], inst['content'])
        ? (inst['positionData'] ?? null)
        : null;
  }
  const applied = { ...((inst['appliedTokens'] as Rec | undefined) ?? {}) };
  const theirs = (main['appliedTokens'] as Rec | undefined) ?? {};
  for (const t of tokens) {
    if (theirs[t] === undefined) delete applied[t];
    else applied[t] = theirs[t];
  }
  out['appliedTokens'] = applied;
  return out as ShapeRecord;
}

/**
 * The layout attributes of the children of a layout go up with it (Penpot
 * `update-flex-child-main-attrs`; every layout in 2.21, `update-layout-children`):
 * its own sizing when it hugs or is fixed, then each child's sizing, limits,
 * margins and alignment.
 */
function pushLayoutChildren(
  ctx: SyncCtx,
  cb: PlanBuilder,
  copyPage: Uuid,
  main: ShapeRecord,
  copy: ShapeRecord,
): void {
  const { b, pageId } = ctx;
  if (main['layout'] !== 'flex' && !(b.v221 && main['layout'])) return;
  if (ctx.newLayouts!.has(main.id as Uuid)) return;
  const sizing = ['layoutItemHSizing', 'layoutItemVSizing'].filter(
    (k) => copy[k] === 'auto' || copy[k] === 'fix',
  );
  propagate(ctx, b.shape(pageId, main.id as Uuid)!, copy, sizing);
  for (const id of childIds(copy)) {
    const child = cb.shape(copyPage, id);
    if (!child || hasSwapGroup(child) || getSwapSlot(child)) continue;
    if (!childIds(main).includes(child.shapeRef as Uuid)) continue;
    propagate(ctx, b.shape(pageId, child.shapeRef as Uuid)!, child, LAYOUT_CHILD_ATTRS);
  }
}

/**
 * 2.21: the layout child groups a copy layer overrides whose main has no
 * layout around it: nothing pushes them, so the copy keeps them as its own.
 */
function unpushedGroups(ctx: SyncCtx, main: ShapeRecord, copy: ShapeRecord): string[] {
  const parent = main.parentId as Uuid;
  if (ctx.b.shape(ctx.pageId, parent)?.['layout'] && !ctx.newLayouts!.has(parent)) return [];
  const items = new Set<string>(LAYOUT_CHILD_ATTRS.map((a) => resolveSyncGroup('rect', a)!));
  return touchedOf(copy).filter((g) => items.has(g));
}

/** What update-main did to the main's structure, for its warning. */
interface StructureNotes {
  added: string[];
  removed: string[];
  /** Of `removed`, those no swap in the copy replaced: the copy may just be behind its main. */
  unswapped: string[];
  moved: string[];
  /** Moved layers with overrides of their own: not pushed in this pass. */
  movedTouched: string[];
  /** Anything else left as the main has it (a variant's name). */
  left: string[];
}

/**
 * Penpot `add-shape-to-main`: copy layer `a` (with its subtree) has no
 * counterpart in the main, so a clone of it goes into the main's `parentId`
 * at the copy's index, repositioned to the main, and the copy's layers point
 * at their new main layers (`shape-ref`). In a library main the clone is the
 * library's write and the `shape-ref`s this file's (Penpot sends those to the
 * library, where the copy's page is not: the copy then re-adds the layer
 * with new ids on the next sync; here the copy keeps its own layers).
 */
function addShapeToMain(
  ctx: SyncCtx,
  cb: PlanBuilder,
  copyPage: Uuid,
  a: ShapeRecord,
  index: number,
  parentId: Uuid,
  notes: StructureNotes,
  read: Uuid[],
  /** The main's child a swapped `a` (2.21) replaces, and the shape that one copies. */
  replaced?: { m: ShapeRecord; at: RefShape | undefined },
): void {
  const { b, pageId } = ctx;
  const copyObjects = cb.objects(copyPage);
  let own: Uuid | undefined;
  if (hasSwapGroup(a)) {
    own = findContentRef(new Map([...ctx.libs, [cb.file.id, cb.scratch]]), copyObjects, a)?.shape
      .id as Uuid | undefined;
    if (!own)
      throw new ComponentError(
        `the component of swapped copy "${String(a.name)}" was not found (its library ${String(a.componentFile)} is not linked)`,
      );
  }
  const from = selrectXY(ctx.rootMain);
  const to = selrectXY(ctx.rootInst);
  const order: Uuid[] = [];
  const walk = (id: Uuid) => {
    order.push(id);
    for (const c of childIds(copyObjects[id])) walk(c);
  };
  walk(a.id as Uuid);
  const ids = new Map<Uuid, Uuid>(order.map((id) => [id, randomUUID() as Uuid]));
  // as a swap does: what refers to the replaced child refers to the new one
  if (replaced) ids.set(a.id as Uuid, replaced.m.id as Uuid);
  const parent = b.shape(pageId, parentId)!;
  const created = new Map<Uuid, ShapeRecord>();
  order.forEach((cid, i) => {
    const src = copyObjects[cid]!;
    read.push(cid);
    const n = movedShape(src, to.x - from.x, to.y - from.y) as ShapeRecord;
    n.id = ids.get(cid)!;
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as Uuid[]).map((c) => ids.get(c) ?? c);
    remapGridCells(n, ids);
    if (i === 0) {
      n.parentId = parentId;
      n.frameId = (parent.type === 'frame' ? parent.id : parent.frameId) as Uuid;
    } else {
      const sp = copyObjects[src.parentId as Uuid]!;
      n.parentId = ids.get(sp.id as Uuid)!;
      n.frameId =
        sp.type === 'frame'
          ? ids.get(sp.id as Uuid)!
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
    cb.setAttrs(copyPage, cid, { shapeRef: n.id }, { ignoreTouched: true });
    // the main has the copy's swaps and overrides now
    if (b.v221 && touchedOf(cb.shape(copyPage, cid)).length)
      cb.ops(copyPage, cid, [{ type: 'set-touched', touched: null }]);
  });
  if (own) {
    const head = ids.get(a.id as Uuid)!;
    if (replaced && inCopy(parent))
      takePosition(b, ctx.libs, pageId, head, replaced.m.shapeRef as Uuid, replaced.at);
    else setSwapRef(b, pageId, head, own, false);
  }
  const groups = [parent, ...parentsOf(b.objects(pageId), parentId)].filter(
    (p) => p.type === 'group' || p.type === 'bool',
  );
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups.map((g) => g.id) });
  notes.added.push(String(a.name));
}
