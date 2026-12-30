/**
 * Geometry of move / resize / rotate on whole subtrees.
 *
 * Penpot stores page-absolute geometry on every shape, so transforming a
 * board or group means rewriting every descendant. Rules (Penpot spec):
 *   - move: translate selrect/points (and path content, text
 *     position-data) of the shape and all its descendants;
 *   - rotate: every shape of the subtree turns around the target's centre;
 *   - resize of a group/bool: its descendants are scaled with it;
 *   - resize of a board: each descendant follows its constraints relative to
 *     that board (`constraintsH/V`, default left/top for direct children and
 *     scale for shapes inside groups — `default-constraints-h/v` in
 *     `geom/shapes/constraints.cljc`), recursively for nested boards. Flex /
 *     grid children are kept relative to the top-left and reported: layout
 *     positions are recomputed by Penpot, not here.
 *   - flip: a mirror matrix (Penpot's resize modifier of -1 on one axis
 *     around the selection's centre, `flip-horizontal-selected`); a
 *     flipped board's children are mirrored with it (its mirrored bounds
 *     are not axis-aligned, so `calc-child-modifiers` keeps the parent's
 *     transform and the constraints move nothing); `transformShape` toggles
 *     `flipX/flipY` and negates the rotation (`adjust-shape-flips`);
 *   - groups and bools get `reg-objects`, which recomputes their selrect
 *     from the children (and the bool content, on the backend);
 *   - board guides (`page.guides` with that `frameId`) follow their board's
 *     x/y (`move-frame-guides`).
 *   - copies: geometric attrs of a shape whose position relative to its
 *     copy root does not change are sent with `ignoreGeometry` so the copy is
 *     not marked as overridden (`calculate-ignore-tree` / `check-delta` in
 *     `data/workspace/modifiers.cljs`).
 */
import type { Change } from '@penpot-tools/penpot-model';
import {
  applyToVector,
  invert,
  isTranslation,
  matrix,
  moveShape,
  multiply,
  rectCenter,
  resizeShape,
  rotateShape,
  scale,
  shapeRenderMatrix,
  transformShape,
  translate,
  type GeometryPatch,
  type Matrix,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { inComponentCopy, type ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { scaleContent } from './scale-content.ts';
import type { Anchor } from './types.ts';

/**
 * What {@link GeometryEdit} needs from its planner: a working state that
 * every emitted change is applied to (a `PlanContext`, or an adapter over
 * the component planners' `PlanBuilder`).
 */
export type GeometryHost = Pick<
  PlanContext,
  'pageId' | 'need' | 'shape' | 'children' | 'ancestors' | 'warn' | 'describe' | 'emit' | 'v221'
> & {
  /** The page's ruler guides, so board guides follow their board (omit: they stay). */
  pageGuides?: () => Record<string, Guide> | undefined;
};

/** A page ruler guide (`page.guides`): absolute position on its axis, optionally tied to a board. */
export interface Guide {
  id: Uuid;
  axis: 'x' | 'y';
  position: number;
  frameId?: Uuid | null;
  color?: string | null;
}

type Rec = Record<string, unknown>;

const GEOMETRY_ATTRS = [
  'x',
  'y',
  'width',
  'height',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'rotation',
  'flipX',
  'flipY',
  'content',
] as const;

/** Penpot's notion of geometric attrs for `ignoreGeometry` (width/height excluded). */
function isGeometricAttr(shape: ShapeRecord, attr: string): boolean {
  if (attr === 'width' || attr === 'height') return false;
  if (attr === 'content') return shape.type === 'path';
  return (GEOMETRY_ATTRS as readonly string[]).includes(attr);
}

const ANCHORS: Record<Anchor, [number, number]> = {
  'top-left': [0, 0],
  top: [0.5, 0],
  'top-right': [1, 0],
  left: [0, 0.5],
  center: [0.5, 0.5],
  right: [1, 0.5],
  'bottom-left': [0, 1],
  bottom: [0.5, 1],
  'bottom-right': [1, 1],
};

export function anchorFractions(anchor: Anchor | undefined): [number, number] {
  return ANCHORS[anchor ?? 'top-left'];
}

function asStored(s: ShapeRecord): StoredGeometry {
  return s as unknown as StoredGeometry;
}

function isContainer(s: ShapeRecord): boolean {
  return s.type === 'frame' || s.type === 'group' || s.type === 'bool';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function hasLayout(s: ShapeRecord | undefined): boolean {
  return s?.['layout'] === 'flex' || s?.['layout'] === 'grid';
}

/** Collects geometry patches over the current working state, then emits them at once. */
export class GeometryEdit {
  private readonly patches = new Map<Uuid, Rec>();
  private readonly order: Uuid[] = [];

  constructor(private readonly ctx: GeometryHost) {}

  /** The shape with the patches collected so far. */
  current(id: Uuid): ShapeRecord {
    const base = this.ctx.need(id);
    const p = this.patches.get(id);
    return p ? ({ ...base, ...p } as ShapeRecord) : base;
  }

  set(id: Uuid, patch: Rec): void {
    const prev = this.patches.get(id);
    if (!prev) this.order.push(id);
    this.patches.set(id, { ...prev, ...patch });
  }

  /**
   * Patch for `s` after `patch`, with text position-data kept consistent.
   * `fit`: the size is the text's own (measured content of an auto-width /
   * auto-height text), not a hand resize, so the grow type is kept.
   */
  private withText(s: ShapeRecord, patch: GeometryPatch, fit = false): Rec {
    const out: Rec = { ...patch };
    if (s.type !== 'text') return out;
    const old = s.selrect as unknown as { x: number; y: number; width: number; height: number };
    const sr = patch.selrect;
    const sameSize =
      Math.abs(old.width - sr.width) < 1e-6 && Math.abs(old.height - sr.height) < 1e-6;
    const pd = s['positionData'];
    if (sameSize) {
      if (Array.isArray(pd)) {
        const dx = sr.x - old.x;
        const dy = sr.y - old.y;
        if (dx !== 0 || dy !== 0) {
          out['positionData'] = (pd as unknown as Rec[]).map((e) => ({
            ...e,
            x: (e['x'] as number) + dx,
            y: (e['y'] as number) + dy,
          }));
        }
      }
    } else {
      if (pd !== undefined && pd !== null) out['positionData'] = null;
      if (fit) return out;
      const grow = s['growType'];
      const wChanged = Math.abs(old.width - sr.width) >= 1e-6;
      const hChanged = Math.abs(old.height - sr.height) >= 1e-6;
      if (
        (grow === 'auto-width' && (wChanged || hChanged)) ||
        (grow === 'auto-height' && hChanged)
      ) {
        out['growType'] = 'fixed';
      }
      this.ctx.warn(
        `text ${this.ctx.describe(s.id as Uuid)} changed size: its line layout (position-data) is cleared and Penpot recomputes it when the page is opened`,
      );
    }
    return out;
  }

  /** Apply the affine page-space matrix `m` to `id` and its whole subtree. */
  transformTree(id: Uuid, m: Matrix): void {
    const s = this.current(id);
    const patch = isTranslation(m)
      ? moveShape(asStored(s), m.e, m.f)
      : transformShape(asStored(s), m);
    this.set(id, this.withText(s, patch));
    if (!isContainer(s)) return;
    // A rigid motion (move, turn, mirror) carries the whole subtree as is; a
    // board that is scaled passes it on through its children's constraints.
    if (s.type === 'frame' && !isRigid(m)) {
      this.propagateFrame(id, s, this.current(id));
      return;
    }
    for (const child of this.ctx.children(id)) this.transformTree(child, m);
  }

  /** Rotate `id` and its subtree by `delta` degrees around `center`. */
  rotateTree(id: Uuid, delta: number, center: { x: number; y: number }): void {
    const s = this.current(id);
    this.set(id, this.withText(s, rotateShape(asStored(s), delta, center)));
    if (!isContainer(s)) return;
    for (const child of this.ctx.children(id)) this.rotateTree(child, delta, center);
  }

  /**
   * Resize `id` to `width`×`height` keeping `anchor` fixed; children follow
   * (see module doc). A hand resize makes an auto-sized text `fixed` (as
   * Penpot's handles do); `fitText` is a text taking its measured size
   * instead, which keeps its grow type.
   */
  resize(
    id: Uuid,
    width: number,
    height: number,
    anchor: Anchor | undefined,
    opts: { fitText?: boolean } = {},
  ): void {
    const s = this.current(id);
    const old = s.selrect as unknown as { width: number; height: number };
    let patch = resizeShape(asStored(s), width, height, { anchor: 'origin' });
    const [fx, fy] = anchorFractions(anchor);
    if (fx !== 0 || fy !== 0) {
      const l = (s.transform as Matrix | undefined) ?? matrix(1, 0, 0, 1, 0, 0);
      const shift = applyToVector(l, {
        x: (old.width - patch.selrect.width) * fx,
        y: (old.height - patch.selrect.height) * fy,
      });
      const moved = moveShape({ ...asStored(s), ...patch } as StoredGeometry, shift.x, shift.y);
      patch = { ...patch, ...moved };
    }
    this.set(id, this.withText(s, patch, opts.fitText === true));
    const next = this.current(id);
    if (s.type === 'frame') this.propagateFrame(id, s, next);
    else if (s.type === 'group' || s.type === 'bool') {
      const m = localMap(s, next, (x0, x1, p0, p1, q0, q1) => scaleAxis(x0, x1, p0, p1, q0, q1));
      for (const child of this.ctx.children(id)) this.transformTree(child, m);
    }
  }

  /**
   * Penpot's scale-content resize (the K tool): `id` and its whole subtree
   * scaled by `factor` around `anchor` of `id`, constraints ignored, with
   * the size-like attributes scaled too (`scaleContent`: stroke widths,
   * radii, shadows, blurs, font sizes, gaps, paddings…). Texts keep their
   * grow type and get their position data scaled. Returns what had to be
   * unbound / unlinked, for the caller's warning.
   */
  scaleTree(
    id: Uuid,
    factor: number,
    anchor: Anchor | undefined,
  ): { unbound: string[]; unlinked: number } {
    const s = this.current(id);
    const pts = (s.points as Array<{ x: number; y: number }> | undefined) ?? [];
    const sr = s.selrect as unknown as { x: number; y: number; width: number; height: number };
    const [fx, fy] = anchorFractions(anchor);
    const origin =
      pts.length === 4
        ? {
            x: pts[0]!.x + fx * (pts[1]!.x - pts[0]!.x) + fy * (pts[3]!.x - pts[0]!.x),
            y: pts[0]!.y + fx * (pts[1]!.y - pts[0]!.y) + fy * (pts[3]!.y - pts[0]!.y),
          }
        : { x: sr.x + fx * sr.width, y: sr.y + fy * sr.height };
    const m = multiply(
      translate(origin.x, origin.y),
      matrix(factor, 0, 0, factor, 0, 0),
      translate(-origin.x, -origin.y),
    );
    const unbound: string[] = [];
    let unlinked = 0;
    const visit = (sid: Uuid) => {
      const c = this.current(sid);
      const geo = transformShape(asStored(c), m);
      const sc = scaleContent(c as unknown as Rec, factor, origin);
      this.set(sid, { ...geo, ...sc.patch });
      unbound.push(...sc.unbound.map((u) => `${this.ctx.describe(sid)} ${u}`));
      if (sc.unlinkedTypography) unlinked++;
      if (isContainer(c)) for (const k of this.ctx.children(sid)) visit(k);
    };
    visit(id);
    return { unbound, unlinked };
  }

  /**
   * `id` follows its parent going from `oldParent` to `newParent` (Penpot
   * `follow-parent-modifiers`): a move or turn moves it rigidly; a resize
   * goes through its constraints (flow items of a layout parent: left/top;
   * defaults: left/top in a board, scale in a group). `subtree`: its
   * descendants follow it, each by its own constraints; otherwise only `id`
   * changes (its children are the caller's).
   */
  followParent(id: Uuid, oldParent: ShapeRecord, newParent: ShapeRecord, subtree: boolean): void {
    const rOld = shapeRenderMatrix(asStored(oldParent));
    const rNew = shapeRenderMatrix(asStored(newParent));
    const rInv = invert(rOld) ?? matrix(1, 0, 0, 1, 0, 0);
    const os = oldParent.selrect as unknown as { width: number; height: number };
    const ns = newParent.selrect as unknown as { width: number; height: number };
    const sameSize = Math.abs(os.width - ns.width) < 1e-9 && Math.abs(os.height - ns.height) < 1e-9;
    const c = this.current(id);
    // A move (or turn) needs no constraints: the child goes with the parent.
    let ch = 'left';
    let cv = 'top';
    if (!sameSize) {
      const inGroup = oldParent.type === 'group' || oldParent.type === 'bool';
      const inFlow = hasLayout(oldParent) && c['layoutItemAbsolute'] !== true;
      if (!inFlow) {
        ch = (c['constraintsH'] as string | undefined) ?? (inGroup ? 'scale' : 'left');
        cv = (c['constraintsV'] as string | undefined) ?? (inGroup ? 'scale' : 'top');
      }
    }
    const m = multiply(rNew, constraintLocal(oldParent, newParent, c, rInv, ch, cv), rInv);
    if (subtree) return this.transformTree(id, m);
    const patch = isTranslation(m)
      ? moveShape(asStored(c), m.e, m.f)
      : transformShape(asStored(c), m);
    this.set(id, this.withText(c, patch));
  }

  /**
   * Children of a board whose geometry went from `oldF` to `newF`. Walks
   * through groups (their selrect is recomputed by reg-objects) down to the
   * leaves and nested boards, each following its own constraints.
   */
  private propagateFrame(frameId: Uuid, oldF: ShapeRecord, newF: ShapeRecord): void {
    const rOld = shapeRenderMatrix(asStored(oldF));
    const rNew = shapeRenderMatrix(asStored(newF));
    const rInv = invert(rOld) ?? matrix(1, 0, 0, 1, 0, 0);
    const pure = multiply(rNew, rInv);
    const os = oldF.selrect as unknown as { width: number; height: number };
    const ns = newF.selrect as unknown as { width: number; height: number };
    // Same size: a rigid motion (move, or a turn from a parent), children follow exactly.
    const sameSize = Math.abs(os.width - ns.width) < 1e-9 && Math.abs(os.height - ns.height) < 1e-9;
    const layout = hasLayout(oldF);
    const visit = (id: Uuid, viaGroup: boolean) => {
      const c = this.current(id);
      if (sameSize) return this.transformTree(id, pure);
      if (c.type === 'group' || c.type === 'bool') {
        for (const k of this.ctx.children(id)) visit(k, true);
        return;
      }
      const inFlow = layout && !viaGroup && c['layoutItemAbsolute'] !== true;
      const ch = inFlow
        ? 'left'
        : ((c['constraintsH'] as string | undefined) ?? (viaGroup ? 'scale' : 'left'));
      const cv = inFlow
        ? 'top'
        : ((c['constraintsV'] as string | undefined) ?? (viaGroup ? 'scale' : 'top'));
      const local = constraintLocal(oldF, newF, c, rInv, ch, cv);
      this.transformTree(id, multiply(rNew, local, rInv));
    };
    for (const child of this.ctx.children(frameId)) visit(child, false);
  }

  /**
   * After {@link resize} of board `id`: the children that do not follow its
   * new size, one `"Name" (why)` each — a child anchored left/top (or
   * centred) whose far edge now ends past the board's, and a large vector
   * (a path, or a board of vectors: a chart, an illustration, at least half
   * the board wide/high) that keeps its size because neither it nor its
   * paths stretch. In-flow children of a flex/grid board are placed by the
   * layout pass (lint reports what sticks out), so only their vectors count.
   */
  notFollowing(id: Uuid): string[] {
    const before = this.ctx.need(id);
    const after = this.current(id);
    if (before.type !== 'frame' || Number(before.rotation ?? 0) !== 0) return [];
    const box = (s: ShapeRecord) =>
      s.selrect as unknown as { x: number; y: number; width: number; height: number };
    const o = box(before);
    const n = box(after);
    const layout = hasLayout(before);
    const out: string[] = [];
    const STRETCH = new Set(['leftright', 'topbottom', 'scale', 'fill']);
    const isVector = (s: ShapeRecord) => s.type === 'path' || s.type === 'bool';
    /** A board drawn only with vectors (an imported svg). */
    const vectorBoard = (s: ShapeRecord): ShapeRecord[] | null => {
      if (s.type !== 'frame') return null;
      const kids = this.ctx.children(s.id as Uuid).map((k) => this.ctx.need(k));
      return kids.length && kids.every((k) => isVector(k) || k.type === 'group') ? kids : null;
    };
    const axes = [
      ['h', 'x', 'width', 'right', 'constraintsH', 'layoutItemHSizing', 'left'],
      ['v', 'y', 'height', 'bottom', 'constraintsV', 'layoutItemVSizing', 'top'],
    ] as const;
    const visit = (cid: Uuid, viaGroup: boolean) => {
      const c = this.ctx.need(cid);
      if (c.type === 'group') {
        for (const k of this.ctx.children(cid)) visit(k, true);
        return;
      }
      const inFlow = layout && !viaGroup && c['layoutItemAbsolute'] !== true;
      const b0 = box(c);
      const b1 = box(this.current(cid));
      const why: string[] = [];
      for (const [, pos, dim, edge, cKey, sKey, start] of axes) {
        if (Math.abs(n[dim] - o[dim]) < 0.5) continue;
        const mode = inFlow
          ? String(c[sKey] ?? 'fix')
          : String(c[cKey] ?? (viaGroup ? 'scale' : start));
        const past = b1[pos] + b1[dim] - (n[pos] + n[dim]);
        const wasIn = b0[pos] + b0[dim] <= o[pos] + o[dim] + 0.5;
        const paths = vectorBoard(c);
        const stretches =
          STRETCH.has(mode) &&
          (!paths ||
            paths.some((p) => STRETCH.has(String(p[cKey] ?? (p.type === 'group' ? '' : start)))));
        if (!inFlow && !STRETCH.has(mode) && mode !== edge && wasIn && past > 0.5)
          why.push(`constraint ${mode}: ${round2(past)}px past the ${edge} edge`);
        else if ((isVector(c) || paths) && !stretches && b0[dim] >= o[dim] / 2)
          why.push(`vector, keeps its ${round2(b0[dim])}px ${dim}`);
      }
      if (why.length) out.push(`${this.ctx.describe(cid)} (${why.join('; ')})`);
    };
    for (const k of this.ctx.children(id)) visit(k, false);
    return out;
  }

  /** Emit one mod-obj per patched shape (+ reg-objects for groups and bools, + board guides). */
  commit(): void {
    const ctx = this.ctx;
    const ids = this.order;
    if (ids.length === 0) return;
    const guideChanges = this.guidesFollowing();
    const changes: Change[] = [];
    for (const id of ids) {
      const before = ctx.need(id);
      const patch = this.patches.get(id)!;
      const ignoreGeom = inComponentCopy(before) && this.keepsPlaceInCopy(id);
      const ops = Object.entries(patch)
        .filter(([k, v]) => JSON.stringify(before[k] ?? null) !== JSON.stringify(v ?? null))
        // 2.21 reads "no flip" said another way as a flip override on a copy
        .filter(([k, v]) => !(ctx.v221 && (k === 'flipX' || k === 'flipY') && !v && !before[k]))
        .map(([attr, val]) => ({
          type: 'set' as const,
          attr,
          val: val === undefined ? null : val,
          ...(ignoreGeom && isGeometricAttr(before, attr) ? { ignoreGeometry: true } : {}),
        }));
      if (ops.length)
        changes.push({ type: 'mod-obj', pageId: ctx.pageId, id, operations: ops } as Change);
    }
    const groups = new Set<Uuid>();
    for (const id of ids) {
      for (const a of [id, ...ctx.ancestors(id)]) {
        const t = ctx.shape(a)?.type;
        if (t === 'group' || t === 'bool') groups.add(a);
      }
    }
    if (groups.size)
      changes.push({ type: 'reg-objects', pageId: ctx.pageId, shapes: [...groups] } as Change);
    ctx.emit(...changes, ...guideChanges);
    this.patches.clear();
    this.order.length = 0;
  }

  /**
   * `move-frame-guides`: the guides of a board whose x/y changed move by the
   * same amount on their axis (Penpot stores absolute guide positions).
   */
  private guidesFollowing(): Change[] {
    const guides = Object.values(this.ctx.pageGuides?.() ?? {});
    if (!guides.length) return [];
    const out: Change[] = [];
    for (const g of guides) {
      const fid = g.frameId as Uuid | null | undefined;
      if (!fid || !this.patches.has(fid)) continue;
      const before = this.ctx.need(fid);
      if (before.type !== 'frame') continue;
      const after = this.current(fid);
      const k = g.axis === 'x' ? 'x' : 'y';
      const box = (sh: ShapeRecord) => sh.selrect as unknown as { x: number; y: number };
      const d = box(after)[k] - box(before)[k];
      if (Math.abs(d) < 1e-9) continue;
      out.push({
        type: 'set-guide',
        pageId: this.ctx.pageId,
        id: g.id,
        params: { ...g, position: g.position + d },
      } as Change);
    }
    return out;
  }

  /** Penpot `check-delta`: same position (±1px), size and orientation relative to the copy root. */
  private keepsPlaceInCopy(id: Uuid): boolean {
    const ctx = this.ctx;
    const rootId = [id, ...ctx.ancestors(id)].find((a) => {
      const s = ctx.shape(a);
      return !!s && s.componentRoot === true;
    });
    if (!rootId) return false;
    const b = ctx.need(id);
    const a = this.current(id);
    const rb = ctx.need(rootId);
    const ra = this.current(rootId);
    if (ctx.v221) return samePlace221(b, a, rb, ra);
    const sel = (s: ShapeRecord) =>
      s.selrect as unknown as { x: number; y: number; width: number; height: number };
    const dx = sel(a).x - sel(ra).x - (sel(b).x - sel(rb).x);
    const dy = sel(a).y - sel(ra).y - (sel(b).y - sel(rb).y);
    const rot = (s: ShapeRecord) => Number(s.rotation ?? 0);
    return (
      Math.abs(dx) < 1 &&
      Math.abs(dy) < 1 &&
      Math.abs(sel(a).width - sel(b).width) < 1e-6 &&
      Math.abs(sel(a).height - sel(b).height) < 1e-6 &&
      Math.abs(rot(a) - rot(ra) - (rot(b) - rot(rb))) < 1e-6
    );
  }
}

/**
 * `keepsPlaceInCopy` in 2.21: position and orientation are read on the copy
 * root's own axes, so a copy turned or flipped whole leaves its layers alone;
 * the turn or flip of the root itself is an override (Penpot 2.21
 * `check-delta`, logic/placement.cljc).
 */
function samePlace221(
  before: ShapeRecord,
  after: ShapeRecord,
  rootBefore: ShapeRecord,
  rootAfter: ShapeRecord,
): boolean {
  const none = matrix(1, 0, 0, 1, 0, 0);
  const place = (s: ShapeRecord, root: ShapeRecord) => {
    const back = (root['transformInverse'] as Matrix | undefined) ?? none;
    const own = (s['transform'] as Matrix | undefined) ?? none;
    const c = centerOf(s);
    const r = centerOf(root);
    const [x, y] = [c.x - r.x, c.y - r.y];
    const at = { x: back.a * x + back.c * y, y: back.b * x + back.d * y };
    return { at, turn: s.id === root.id ? own : multiply(back, own) };
  };
  const p = place(before, rootBefore);
  const q = place(after, rootAfter);
  const size = (s: ShapeRecord) => s.selrect as unknown as { width: number; height: number };
  const close = (x: number, y: number) => Math.abs(x - y) <= 1e-3;
  return (
    Math.abs(p.at.x - q.at.x) < 1 &&
    Math.abs(p.at.y - q.at.y) < 1 &&
    close(size(before).width, size(after).width) &&
    close(size(before).height, size(after).height) &&
    (['a', 'b', 'c', 'd'] as const).every((k) => close(p.turn[k], q.turn[k]))
  );
}

type AxisMap = (
  c0: number,
  c1: number,
  p0: number,
  p1: number,
  q0: number,
  q1: number,
) => [number, number];

/** x' = s·x + t that maps the parent axis [p0,p1] → [q0,q1] by scaling. */
function scaleAxis(
  _c0: number,
  _c1: number,
  p0: number,
  p1: number,
  q0: number,
  q1: number,
): [number, number] {
  const s = (q1 - q0) / Math.max(p1 - p0, 1e-9);
  return [s, q0 - s * p0];
}

function constraintAxis(kind: string): AxisMap {
  switch (kind) {
    case 'right':
    case 'bottom':
      return (_c0, _c1, _p0, p1, _q0, q1) => [1, q1 - p1];
    case 'center':
      return (_c0, _c1, p0, p1, q0, q1) => [1, (q0 + q1 - p0 - p1) / 2];
    case 'leftright':
    case 'topbottom':
      return (c0, c1, p0, p1, q0, q1) => {
        const n0 = c0 + (q0 - p0);
        const n1 = Math.max(c1 + (q1 - p1), n0 + 0.01);
        const s = (n1 - n0) / Math.max(c1 - c0, 1e-9);
        return [s, n0 - s * c0];
      };
    case 'scale':
      return scaleAxis;
    default: // left / top
      return (_c0, _c1, p0, _p1, q0) => [1, q0 - p0];
  }
}

/** Matrix in the frame's local (selrect) space mapping old → new for one child. */
function constraintLocal(
  oldF: ShapeRecord,
  newF: ShapeRecord,
  child: ShapeRecord,
  rInv: Matrix,
  ch: string,
  cv: string,
): Matrix {
  const pts = ((child.points as Array<{ x: number; y: number }> | undefined) ?? []).map((p) => ({
    x: rInv.a * p.x + rInv.c * p.y + rInv.e,
    y: rInv.b * p.x + rInv.d * p.y + rInv.f,
  }));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const o = oldF.selrect as unknown as { x: number; y: number; width: number; height: number };
  const n = newF.selrect as unknown as { x: number; y: number; width: number; height: number };
  const [sx, tx] = constraintAxis(ch)(
    Math.min(...xs),
    Math.max(...xs),
    o.x,
    o.x + o.width,
    n.x,
    n.x + n.width,
  );
  const [sy, ty] = constraintAxis(cv)(
    Math.min(...ys),
    Math.max(...ys),
    o.y,
    o.y + o.height,
    n.y,
    n.y + n.height,
  );
  return matrix(sx, 0, 0, sy, tx, ty);
}

/**
 * Penpot's flip (`flip-horizontal-selected` / `-vertical-`): a resize of -1
 * on one page axis around `center` (the selection's centre).
 */
export function mirror(axis: 'horizontal' | 'vertical', center: { x: number; y: number }): Matrix {
  return axis === 'horizontal' ? scale(-1, 1, center) : scale(1, -1, center);
}

/**
 * Mirror `s` across its own centre on its own (rotated) axis: what setting
 * `flipX` / `flipY` means for one layer. `R·F·S·(R·F)⁻¹` around the centre
 * keeps the rotation and toggles the flag.
 */
export function ownMirror(s: ShapeRecord, axis: 'x' | 'y'): Matrix {
  const l = (s.transform as Matrix | undefined) ?? matrix(1, 0, 0, 1, 0, 0);
  const lin = { ...l, e: 0, f: 0 };
  const inv = invert(lin) ?? matrix(1, 0, 0, 1, 0, 0);
  const c = centerOf(s);
  return multiply(
    translate(c.x, c.y),
    lin,
    axis === 'x' ? scale(-1, 1) : scale(1, -1),
    inv,
    translate(-c.x, -c.y),
  );
}

/** Centre of the box around every point of `shapes` (Penpot `shapes->rect`). */
export function selectionCenter(shapes: readonly ShapeRecord[]): { x: number; y: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of shapes) {
    const pts = (s.points as Array<{ x: number; y: number }> | undefined) ?? [];
    const sr = s.selrect as unknown as { x: number; y: number; width: number; height: number };
    const list = pts.length
      ? pts
      : [
          { x: sr.x, y: sr.y },
          { x: sr.x + sr.width, y: sr.y + sr.height },
        ];
    for (const p of list) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  }
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/** Page-space matrix taking shape `a` (old) to `b` (new) with `axis` per local axis. */
function localMap(a: ShapeRecord, b: ShapeRecord, axis: AxisMap): Matrix {
  const rOld = shapeRenderMatrix(asStored(a));
  const rNew = shapeRenderMatrix(asStored(b));
  const rInv = invert(rOld) ?? matrix(1, 0, 0, 1, 0, 0);
  const o = a.selrect as unknown as { x: number; y: number; width: number; height: number };
  const n = b.selrect as unknown as { x: number; y: number; width: number; height: number };
  const [sx, tx] = axis(o.x, o.x + o.width, o.x, o.x + o.width, n.x, n.x + n.width);
  const [sy, ty] = axis(o.y, o.y + o.height, o.y, o.y + o.height, n.y, n.y + n.height);
  return multiply(rNew, matrix(sx, 0, 0, sy, tx, ty), rInv);
}

export function centerOf(s: ShapeRecord): { x: number; y: number } {
  return rectCenter(
    s.selrect as unknown as { x: number; y: number; width: number; height: number },
  );
}

export function translation(dx: number, dy: number): Matrix {
  return translate(dx, dy);
}

/** No scale or shear: an orthonormal linear part (a turn, a mirror, or neither). */
function isRigid(m: Matrix, eps = 1e-9): boolean {
  return (
    Math.abs(m.a * m.a + m.b * m.b - 1) <= eps &&
    Math.abs(m.c * m.c + m.d * m.d - 1) <= eps &&
    Math.abs(m.a * m.c + m.b * m.d) <= eps
  );
}
