/**
 * Re-lays out flex / grid boards on a working copy of a page, the way the
 * Penpot editor does after an edit, and records which shapes moved.
 *
 * Spec: the editor's WASM modifier propagation (render-wasm
 * `shapes/modifiers.rs` `propagate_modifiers`, `constraints.rs`; read,
 * re-implemented). With `renderer: 'svg'` each board is solved with the CLJS
 * rules (`flex-cljs.ts`, `grid-cljs.ts`, mins from `min-size-layout`) on the
 * same propagation: the CLJS one (`geom/modifiers.cljc`
 * `set-objects-modifiers`) lays the tree out top-down once, then re-lays out
 * each hugging board's tree bottom-up. Neither is always a fixed point: when
 * a hugging column grows and a fill wrap board in it rewraps, CLJS leaves
 * the wrap board and the column at their old heights, WASM the column
 * (conformance 'hugging column: a sibling grows, a fill wrap board
 * rewraps'); we write the settled result. From a stale nested
 * state the editor may also need a second update:
 *
 * - dirty boards are laid out in rounds, deepest first; a board whose
 *   layout resized a child board marks that child dirty, and a hugging
 *   board that changes size marks its layout parent dirty (through groups);
 *   CLJS: so does a fill board whose content size changed (its min there);
 * - a child is moved / resized only when it is off by more than 0.01;
 * - moving a shape moves its whole subtree; resizing propagates to the
 *   children: flow children of a layout board keep their offset from its
 *   top-left (`left`/`top`), absolute children and children of plain boards
 *   follow their constraints (default left/top), children of groups follow
 *   theirs with `scale` as the default;
 * - group bounds are the union of their children (masked groups: the mask);
 * - texts whose box changes are re-measured (auto-height: new height at the
 *   new width; auto-width: content size) and get fresh position-data; that
 *   can change a hugging board again, so measuring and laying out alternate
 *   until nothing moves.
 */
import { cloneFile } from '../clone-file.ts';
import {
  applyToPoint,
  identity,
  invert,
  isTranslation,
  matrix,
  matrixEquals,
  moveShape,
  multiply,
  scale as scaleMatrix,
  shapeRenderMatrix,
  transformShape,
  translate,
  type Matrix,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { getParentIds, type Objects, type ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';
import type { EditorRenderer } from '../client/editor-renderer.ts';
import { flexOrder, MIN_SIZE, solveFlex, type Box, type LayoutResult } from './flex.ts';
import { cljsFlexContentBounds, solveFlexCljs } from './flex-cljs.ts';
import {
  gridContentSize,
  solveGrid,
  type GridCell,
  type GridInput,
  type GridTrack,
} from './grid.ts';
import { cljsGridContentSize, solveGridCljs } from './grid-cljs.ts';
import { containerProps, itemProps, layoutAbove, layoutKind, storedPadding } from './props.ts';

type Rec = Record<string, unknown>;

export interface MeasureInput {
  content: unknown;
  growType: 'auto-width' | 'auto-height' | 'fixed';
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}

export interface MeasureOutput {
  width: number;
  height: number;
  positionData: unknown[];
  warnings: string[];
}

/**
 * penpot-text's `measureTexts` shape (injected so the engine stays I/O free
 * in tests). `renderer`: which Penpot text renderer to agree with.
 */
export type TextMeasurer = (
  inputs: MeasureInput[],
  /** `teamId`: the file's team, whose own fonts the texts may use. */
  opts?: { renderer?: EditorRenderer; teamId?: string },
) => Promise<MeasureOutput[]>;

export interface ReflowOptions {
  measureText?: TextMeasurer | null;
  /**
   * Which editor to lay out as (`client/editor-renderer.ts`): `wasm`
   * (default) the WASM layout, `svg` the CLJS one; texts are measured for
   * the same renderer.
   */
  renderer?: EditorRenderer;
  /** The file is in the 2.21 format (`isPenpot221File`): lay out as that version. */
  v221?: boolean;
  /** Rounds of layout + text measurement before giving up. Default 24. */
  maxRounds?: number;
  /** The file's team, passed to `measureText` (its team fonts). */
  teamId?: string;
}

/** What one board's layout changed: its items moved/resized, and whether it re-hugged. */
export interface BoardReflow {
  items: Set<Uuid>;
  hug: boolean;
}

const EPS = MIN_SIZE;
/** CLJS: how many times one fill board's content may lay its parent out again in a run. */
const MAX_CONTENT_MARKS = 8;
/** The same while each change is clearly smaller than the last (it converges). */
const MAX_CONTENT_MARKS_CONVERGING = 64;
/** CLJS: how many times a run lays every board out again after a content floor (`run`). */
const MAX_FLOOR_PASSES = 6;

/** What a measurement depends on: grow type, box and content. */
function key(grow: string, box: { width: number; height: number }, s: ShapeRecord): string {
  return `${grow}|${box.width.toFixed(3)}|${box.height.toFixed(3)}|${JSON.stringify(s['content'] ?? null)}`;
}

function isTextShape(s: ShapeRecord | undefined): boolean {
  return s?.type === 'text';
}

function selrectOf(s: ShapeRecord): Box {
  const sr = s.selrect as unknown as Box | undefined;
  return sr
    ? { x: sr.x, y: sr.y, width: sr.width, height: sr.height }
    : {
        x: Number(s['x'] ?? 0),
        y: Number(s['y'] ?? 0),
        width: Number(s['width'] ?? 0),
        height: Number(s['height'] ?? 0),
      };
}

function aabb(points: ReadonlyArray<{ x: number; y: number }>): Box {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const p of points) {
    x1 = Math.min(x1, p.x);
    y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x);
    y2 = Math.max(y2, p.y);
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** The shape's linear transform is a rotation and/or flip (no skew, no scale): layout can run in its frame. */
function isRigid(m: unknown): boolean {
  const t = m as Matrix | undefined;
  if (!t) return true;
  // The editor saves geometry through float32: allow its noise.
  const tol = 1e-3;
  const ortho = Math.abs(t.a * t.c + t.b * t.d) < tol;
  return (
    ortho && Math.abs(Math.hypot(t.a, t.b) - 1) < tol && Math.abs(Math.hypot(t.c, t.d) - 1) < tol
  );
}

/** Local (selrect) frame of a shape → page: T(c)·transform·T(−c). */
function renderOf(s: ShapeRecord): Matrix {
  return s.transform ? shapeRenderMatrix(s as unknown as StoredGeometry) : identity();
}

function invOrId(m: Matrix): Matrix {
  return invert(m) ?? identity();
}

/** Per axis: the child interval after its parent went from [p0,p1] to [q0,q1]. */
function constrainAxis(
  kind: string,
  p0: number,
  p1: number,
  q0: number,
  q1: number,
  c0: number,
  c1: number,
  v221 = false,
): [number, number] {
  const w = c1 - c0;
  switch (kind) {
    case 'right':
    case 'bottom':
      return [q1 - (p1 - c1) - w, q1 - (p1 - c1)];
    case 'center': {
      const n0 = q0 + (c0 - p0) + (q1 - q0 - (p1 - p0)) / 2;
      return [n0, n0 + w];
    }
    case 'leftright':
    case 'topbottom': {
      const n0 = q0 + (c0 - p0);
      const n1 = q1 - (p1 - c1);
      // 2.21: sides that crossed leave the length between them, not a flip
      return [n0, v221 ? n0 + Math.max(Math.abs(n1 - n0), MIN_SIZE) : Math.max(n1, n0 + MIN_SIZE)];
    }
    case 'scale': {
      const s = (q1 - q0) / Math.max(p1 - p0, 1e-9);
      return [q0 + (c0 - p0) * s, q0 + (c1 - p0) * s];
    }
    default: // left / top
      return [q0 + (c0 - p0), q0 + (c0 - p0) + w];
  }
}

/** Axis-aligned matrix taking box `a` to box `b`. */
function boxMap(a: Box, b: Box): Matrix {
  // a size at or below zero would map to a flip: never smaller than the min size
  const sx = a.width > 1e-9 ? Math.max(b.width, MIN_SIZE) / a.width : 1;
  const sy = a.height > 1e-9 ? Math.max(b.height, MIN_SIZE) / a.height : 1;
  return matrix(sx, 0, 0, sy, b.x - a.x * sx, b.y - a.y * sy);
}

export class LayoutWork {
  /** Original records of the shapes this work changed (for the diff into changes). */
  readonly before = new Map<Uuid, ShapeRecord>();
  readonly boards = new Map<Uuid, BoardReflow>();
  readonly warnings: string[] = [];
  /** Groups / bools whose children moved: `reg-objects` recomputes them on the backend. */
  readonly groups = new Set<Uuid>();
  /** Texts whose box changed and that need measuring. */
  readonly textsPending = new Set<Uuid>();
  /** Texts whose old position-data no longer fits their box (resized here). */
  private pdStale = new Set<Uuid>();
  /** Texts left without position-data (no measurer, or measuring failed). */
  readonly textsUnmeasured = new Set<Uuid>();
  /** Boards laid out at least once. */
  readonly laidOut = new Set<Uuid>();
  /** Dirty boards left alone (skewed transform). */
  private skipped = new Set<Uuid>();
  private dirty = new Set<Uuid>();
  /**
   * CLJS: how far each fill layout board's content passed its own size when
   * its parent was last marked for it, and how many times it was marked.
   */
  private readonly contentSeen = new Map<
    Uuid,
    { x: number; y: number; step: number; marks: number }
  >();
  /** CLJS: boards whose content swung or grew: it only grows from then on (this run). */
  private readonly contentFloor = new Map<Uuid, { width: number; height: number }>();
  private measuredKey = new Map<Uuid, string>();

  constructor(
    readonly objects: Objects,
    private readonly opts: ReflowOptions = {},
  ) {}

  warn(msg: string): void {
    if (!this.warnings.includes(msg)) this.warnings.push(msg);
  }

  children(id: Uuid): Uuid[] {
    return ((this.objects[id]?.['shapes'] as Uuid[] | undefined) ?? []).filter(
      (c) => !!this.objects[c],
    );
  }

  depth(id: Uuid): number {
    return getParentIds(this.objects, id).length;
  }

  describe(id: Uuid): string {
    return `"${String(this.objects[id]?.name ?? id)}"`;
  }

  /** Mark a board for layout. */
  markDirty(id: Uuid): void {
    if (layoutKind(this.objects[id])) this.dirty.add(id);
  }

  /** The layout board `id` belongs to as an item (walking up through groups), if any. */
  layoutParentOf(id: Uuid): Uuid | undefined {
    return layoutAbove(this.objects, this.objects[id]?.parentId as Uuid | undefined);
  }

  /** Something about `id` changed its box: lay out the board it sits in. */
  markItemChanged(id: Uuid): void {
    const p = this.layoutParentOf(id);
    if (p) this.dirty.add(p);
  }

  // ------------------------------------------------------------------ bounds

  /**
   * Bounding box in the frame `inv` maps page points into (default: page
   * axes). Groups: union of their children; masked groups: the mask.
   */
  bounds(id: Uuid, inv?: Matrix): Box {
    const s = this.objects[id]!;
    if (s.type === 'group') {
      const kids = this.children(id);
      if (kids.length) {
        if (s['maskedGroup'] === true) return this.bounds(kids[0]!, inv);
        const boxes = kids.map((k) => this.bounds(k, inv));
        return aabb(
          boxes.flatMap((b) => [
            { x: b.x, y: b.y },
            { x: b.x + b.width, y: b.y + b.height },
          ]),
        );
      }
    }
    const pts = s.points as unknown as Array<{ x: number; y: number }> | undefined;
    if (pts && pts.length === 4) return aabb(inv ? pts.map((p) => applyToPoint(inv, p)) : pts);
    const sr = selrectOf(s);
    if (!inv) return sr;
    return aabb([
      applyToPoint(inv, { x: sr.x, y: sr.y }),
      applyToPoint(inv, { x: sr.x + sr.width, y: sr.y + sr.height }),
    ]);
  }

  // --------------------------------------------------------------- mutations

  private snapshot(id: Uuid): void {
    if (!this.before.has(id)) this.before.set(id, cloneFile(this.objects[id]!));
  }

  private patch(id: Uuid, p: Rec): void {
    this.snapshot(id);
    Object.assign(this.objects[id]!, p);
  }

  /**
   * Apply the page-space matrix `m` to `id` and its subtree. Children of a
   * resized shape follow their constraints in its own (unrotated) frame.
   */
  transformTree(id: Uuid, m: Matrix): void {
    const s = this.objects[id];
    if (!s) return;
    const move = isTranslation(m, 1e-12);
    const isGroup = s.type === 'group' || s.type === 'bool';
    const r0 = renderOf(s);
    const r0inv = invOrId(r0);
    // the box children are constrained to, in the shape's frame
    const before = isGroup ? this.bounds(id, r0inv) : selrectOf(s);
    const oldSr = selrectOf(s);
    const g = move
      ? moveShape(s as unknown as StoredGeometry, m.e, m.f)
      : transformShape(s as unknown as StoredGeometry, m);
    this.patch(id, g as unknown as Rec);
    if (isTextShape(s)) {
      const sr = selrectOf(s);
      const sameSize =
        Math.abs(sr.width - oldSr.width) < 1e-6 && Math.abs(sr.height - oldSr.height) < 1e-6;
      const pd = s['positionData'];
      if (sameSize && Array.isArray(pd)) {
        const dx = sr.x - oldSr.x;
        const dy = sr.y - oldSr.y;
        if (dx || dy)
          s['positionData'] = (pd as Rec[]).map((e) => ({
            ...e,
            x: Number(e['x']) + dx,
            y: Number(e['y']) + dy,
          }));
      } else if (!sameSize) {
        this.textsPending.add(id);
        this.pdStale.add(id);
      }
    }
    if (isGroup) this.groups.add(id);
    const kids = this.children(id);
    if (!kids.length) return;
    if (move) {
      for (const k of kids) this.transformTree(k, m);
      return;
    }
    const r1 = renderOf(s);
    let after: Box;
    if (isGroup) {
      const local = multiply(invOrId(r1), m, r0);
      after = aabb([
        applyToPoint(local, { x: before.x, y: before.y }),
        applyToPoint(local, { x: before.x + before.width, y: before.y + before.height }),
      ]);
    } else {
      after = selrectOf(s);
    }
    const layout = !!layoutKind(s);
    for (const k of kids) {
      const c = this.objects[k]!;
      let ch: string;
      let cv: string;
      if (isGroup) {
        ch = (c['constraintsH'] as string | undefined) ?? 'scale';
        cv = (c['constraintsV'] as string | undefined) ?? 'scale';
      } else if (layout && c['layoutItemAbsolute'] !== true) {
        ch = 'left';
        cv = 'top';
      } else {
        ch = (c['constraintsH'] as string | undefined) ?? 'left';
        cv = (c['constraintsV'] as string | undefined) ?? 'top';
      }
      if (ch === 'scale' && cv === 'scale') {
        this.transformTree(k, m);
        continue;
      }
      const cb = this.bounds(k, r0inv);
      const [x0, x1] = constrainAxis(
        ch,
        before.x,
        before.x + before.width,
        after.x,
        after.x + after.width,
        cb.x,
        cb.x + cb.width,
        this.opts.v221,
      );
      const [y0, y1] = constrainAxis(
        cv,
        before.y,
        before.y + before.height,
        after.y,
        after.y + after.height,
        cb.y,
        cb.y + cb.height,
        this.opts.v221,
      );
      const target = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      const cm = multiply(r1, boxMap(cb, target), r0inv);
      if (matrixEquals(cm, identity(), 1e-9)) continue;
      this.transformTree(k, cm);
    }
    if (layout) this.dirty.add(id);
  }

  /** Resize `id` in its own frame, keeping its (local) top-left corner. */
  resizeTo(id: Uuid, width: number, height: number): void {
    const s = this.objects[id]!;
    const r = renderOf(s);
    const rinv = invOrId(r);
    const b = s.type === 'group' ? this.bounds(id, rinv) : selrectOf(s);
    this.transformTree(id, multiply(r, boxMap(b, { ...b, width, height }), rinv));
  }

  // ------------------------------------------------------------------ layout

  private get renderer(): EditorRenderer {
    return this.opts.renderer ?? 'wasm';
  }

  private layoutInput(id: Uuid) {
    const s = this.objects[id]!;
    const props = containerProps(s, this.renderer, this.opts.v221);
    const it = itemProps(s, this.renderer, this.opts.v221);
    const kids = this.children(id);
    const visible = kids.filter((k) => this.objects[k]!['hidden'] !== true);
    const box = selrectOf(s);
    // 2.21: a board that fits its content keeps its own min / max
    const format = this.opts.v221
      ? {
          v221: true,
          own: {
            ...(it.minW !== undefined ? { minW: it.minW } : {}),
            ...(it.maxW !== undefined ? { maxW: it.maxW } : {}),
            ...(it.minH !== undefined ? { minH: it.minH } : {}),
            ...(it.maxH !== undefined ? { maxH: it.maxH } : {}),
          },
        }
      : {};
    // the paddings the CLJS hug adds: as stored, by type in 2.21
    const hugPadding = this.opts.v221 ? props.padding : storedPadding(s);
    return { s, props, it, kids, visible, box, format, hugPadding };
  }

  /** In-flow children of a flex board, in layout order. */
  private flexItems(id: Uuid, reverse: boolean): Uuid[] {
    return flexOrder(this.children(id), reverse).filter((k) => {
      const c = this.objects[k]!;
      return c['layoutItemAbsolute'] !== true && c['hidden'] !== true;
    });
  }

  private gridInput(id: Uuid, rinv: Matrix): GridInput {
    const { s, props, it, kids, box, format } = this.layoutInput(id);
    const cljs = this.renderer === 'svg';
    const cells = Object.values(
      (s['layoutGridCells'] as Record<string, Rec> | undefined) ?? {},
    ).map((c): GridCell => {
      const shapes = (c['shapes'] as Uuid[] | undefined) ?? [];
      const cell: GridCell = {
        row: Number(c['row'] ?? 1),
        column: Number(c['column'] ?? 1),
        rowSpan: Number(c['rowSpan'] ?? 1),
        columnSpan: Number(c['columnSpan'] ?? 1),
      };
      if (typeof c['alignSelf'] === 'string') cell.alignSelf = c['alignSelf'];
      if (typeof c['justifySelf'] === 'string') cell.justifySelf = c['justifySelf'];
      if (shapes[0] && kids.includes(shapes[0])) cell.shape = shapes[0];
      if (cljs) cell.shapes = shapes.filter((x) => kids.includes(x));
      return cell;
    });
    const tracks = (v: unknown): GridTrack[] =>
      ((v as Rec[] | undefined) ?? []).map((t) => ({
        type: (t['type'] as GridTrack['type']) ?? 'flex',
        value: Number(t['value'] ?? 1),
      }));
    // CLJS: the grid sees its visible, in-flow children only
    const children = cljs
      ? kids.filter((k) => {
          const c = this.objects[k]!;
          return c['layoutItemAbsolute'] !== true && c['hidden'] !== true;
        })
      : kids;
    return {
      box,
      props,
      ...format,
      autoW: it.hSizing === 'auto',
      autoH: it.vSizing === 'auto',
      columns: tracks(s['layoutGridColumns']),
      rows: tracks(s['layoutGridRows']),
      cells,
      children: children.map((k) => this.flexChild(k, rinv)),
    };
  }

  /** {@link contentOf}, never below the floor a swinging board was given. */
  private minContent(
    id: Uuid,
  ): { kind: 'flex' | 'grid'; width: number; height: number } | undefined {
    const c = this.contentOf(id);
    const f = this.contentFloor.get(id);
    if (!c || !f) return c;
    f.width = Math.max(f.width, c.width);
    f.height = Math.max(f.height, c.height);
    return { ...c, width: f.width, height: f.height };
  }

  /**
   * CLJS (`min-size-layout`): the size a fill flex / grid board's own
   * content needs, in its own frame (its children where they are now).
   * WASM in 2.21 (`grid_content_size`): the same, of grid boards only.
   */
  private contentOf(
    id: Uuid,
  ): { kind: 'flex' | 'grid'; width: number; height: number } | undefined {
    const s = this.objects[id];
    const kind = layoutKind(s);
    if (!s || !kind || !isRigid(s.transform)) return undefined;
    const rinv = invOrId(renderOf(s));
    const { props, box, format, hugPadding: stored } = this.layoutInput(id);
    if (this.renderer !== 'svg')
      return this.opts.v221 && kind === 'grid'
        ? { kind, ...gridContentSize(this.gridInput(id, rinv)) }
        : undefined;
    if (kind === 'grid') {
      const size = cljsGridContentSize({ ...this.gridInput(id, rinv), storedPadding: stored });
      return { kind, ...size };
    }
    const items = this.flexItems(id, props.dir.endsWith('reverse')).map((k) =>
      this.flexChild(k, rinv),
    );
    const b = cljsFlexContentBounds(
      { box, props, ...format, autoW: false, autoH: false, children: items },
      new Map(items.map((c) => [c.id, c.box])),
      stored,
      true,
    );
    return { kind, width: b ? b.width : box.width, height: b ? b.height : box.height };
  }

  /** Lay out board `id` once. Returns true when anything moved or resized. */
  layoutOnce(id: Uuid): boolean {
    const s = this.objects[id];
    const kind = layoutKind(s);
    if (!s || !kind) return false;
    if (!isRigid(s.transform)) {
      this.skipped.add(id);
      return false;
    }
    this.laidOut.add(id);
    const { props, it, visible, box, format, hugPadding } = this.layoutInput(id);
    const cljs = this.renderer === 'svg';
    // Lay out in the board's own frame (rotated / flipped boards included),
    // then map every move and resize back through it.
    const r = renderOf(s);
    const rinv = invOrId(r);
    const toPage = (local: Matrix) => multiply(r, local, rinv);
    let res: LayoutResult;
    if (kind === 'flex') {
      const inFlow = this.flexItems(id, props.dir.endsWith('reverse'));
      const input = {
        box,
        props,
        ...format,
        autoW: visible.length > 0 && it.hSizing === 'auto',
        autoH: visible.length > 0 && it.vSizing === 'auto',
        children: inFlow.map((k) => this.flexChild(k, rinv)),
      };
      res = cljs ? solveFlexCljs({ ...input, storedPadding: hugPadding }) : solveFlex(input);
      if (inFlow.length === 0) {
        res = { ...res, width: box.width, height: box.height };
      }
    } else {
      const input = this.gridInput(id, rinv);
      res = cljs ? solveGridCljs({ ...input, storedPadding: hugPadding }) : solveGrid(input);
      const placed = this.children(id).filter(
        (k) => this.objects[k]!['layoutItemAbsolute'] !== true,
      );
      if (placed.length === 0) res = { ...res, width: box.width, height: box.height };
    }

    let changed = false;
    const record = (k: Uuid) => {
      const b = this.boards.get(id) ?? { items: new Set<Uuid>(), hug: false };
      b.items.add(k);
      this.boards.set(id, b);
    };
    for (const p of res.children) {
      const k = p.id as Uuid;
      const cur = this.bounds(k, rinv);
      if (Math.abs(p.width - cur.width) > EPS || Math.abs(p.height - cur.height) > EPS) {
        const sx = cur.width > 1e-9 ? p.width / cur.width : 1;
        const sy = cur.height > 1e-9 ? p.height / cur.height : 1;
        this.transformTree(
          k,
          toPage(multiply(translate(cur.x, cur.y), scaleMatrix(sx, sy), translate(-cur.x, -cur.y))),
        );
        this.markDirty(k);
        changed = true;
        record(k);
      }
      const now = this.bounds(k, rinv);
      const dx = p.x - now.x;
      const dy = p.y - now.y;
      if (Math.abs(dx) > EPS || Math.abs(dy) > EPS) {
        this.transformTree(k, toPage(translate(dx, dy)));
        changed = true;
        record(k);
      }
    }
    if (Math.abs(res.width - box.width) > EPS || Math.abs(res.height - box.height) > EPS) {
      this.resizeTo(id, res.width, res.height);
      this.dirty.delete(id); // its children keep their offsets: no new layout of its own needed
      const b = this.boards.get(id) ?? { items: new Set<Uuid>(), hug: false };
      b.hug = true;
      this.boards.set(id, b);
      this.markItemChanged(id);
      changed = true;
    }
    // CLJS: a fill flex / grid board's content is its min in a grid parent,
    // and a fill grid board's in a flex one too (`min-size-layout`,
    // `cljsLayoutMin`), so new content lays the parent out again. What is
    // compared is how far the content passes the board along its fill axes:
    // content that follows the board's own size (fill children) does not
    // move that, so the parent is not laid out again for it (no ping-pong).
    // WASM in 2.21 has that floor for a grid board in a grid.
    const parent = cljs || this.opts.v221 ? this.layoutParentOf(id) : undefined;
    const inGrid = !!parent && layoutKind(this.objects[parent]) === 'grid';
    if (parent && (cljs ? kind === 'grid' || inGrid : kind === 'grid' && inGrid)) {
      const hFill = it.hSizing === 'fill';
      const vFill = it.vSizing === 'fill';
      const c = hFill || vFill ? this.minContent(id) : undefined;
      if (c) {
        const excess = {
          x: hFill ? c.width - Number(s['width']) : 0,
          y: vFill ? c.height - Number(s['height']) : 0,
        };
        const seen = this.contentSeen.get(id);
        const step = seen
          ? Math.max(Math.abs(seen.x - excess.x), Math.abs(seen.y - excess.y))
          : Infinity;
        if (step > EPS) {
          const marks = (seen?.marks ?? 0) + 1;
          // Converging (each change clearly smaller than the last): more
          // rounds. Not converging (it swings or grows): from then on its
          // content only grows, so a swing settles on its larger state, the
          // same on every write.
          const converging = seen !== undefined && (step < seen.step * 0.9 || step < 5 * EPS);
          if (!converging && marks > MAX_CONTENT_MARKS && !this.contentFloor.has(id))
            this.contentFloor.set(id, { width: c.width, height: c.height });
          if (marks > MAX_CONTENT_MARKS_CONVERGING) {
            this.warn(
              `layout did not settle: the content of ${this.describe(id)} kept changing with its size; the result may differ from Penpot's`,
            );
          } else {
            this.contentSeen.set(id, { ...excess, step, marks });
            this.markItemChanged(id);
          }
        }
      }
    }
    return changed;
  }

  private flexChild(k: Uuid, inv: Matrix) {
    const c = this.objects[k]!;
    const it = itemProps(c, this.renderer, this.opts.v221);
    // An auto-sized text keeps its content size along its grow axes: the
    // editor's layout snaps it back right after a fill resize and does not
    // lay it out again (render-wasm `propagate_transform`), so `fill` has no
    // effect there. Honouring it would ping-pong fill ↔ measurement.
    const grow = c.type === 'text' ? c['growType'] : undefined;
    const out = {
      id: k,
      box: this.bounds(k, inv),
      hFill: it.hSizing === 'fill' && grow !== 'auto-width',
      vFill: it.vSizing === 'fill' && grow !== 'auto-width' && grow !== 'auto-height',
      margin: it.margin,
      ...(it.minW !== undefined ? { minW: it.minW } : {}),
      ...(it.maxW !== undefined ? { maxW: it.maxW } : {}),
      ...(it.minH !== undefined ? { minH: it.minH } : {}),
      ...(it.maxH !== undefined ? { maxH: it.maxH } : {}),
      ...(it.alignSelf ? { alignSelf: it.alignSelf } : {}),
    };
    if ((this.renderer === 'svg' || this.opts.v221) && (out.hFill || out.vFill)) {
      const content = this.minContent(k);
      if (content) return { ...out, content };
    }
    return out;
  }

  // ------------------------------------------------------------------- texts

  private async measurePending(): Promise<boolean> {
    if (this.textsPending.size === 0) return false;
    const ids = [...this.textsPending];
    this.textsPending.clear();
    const measure = this.opts.measureText;
    if (!measure) {
      for (const id of ids) this.textsUnmeasured.add(id);
      return false;
    }
    const jobs: Array<{ id: Uuid; input: MeasureInput }> = [];
    for (const id of ids) {
      const s = this.objects[id];
      if (!s || s.type !== 'text') continue;
      const sr = selrectOf(s);
      const growType = ((s['growType'] as MeasureInput['growType'] | undefined) ??
        'fixed') as MeasureInput['growType'];
      if (this.measuredKey.get(id) === key(growType, sr, s) && Array.isArray(s['positionData']))
        continue;
      jobs.push({
        id,
        input: {
          content: s['content'],
          growType,
          width: sr.width,
          height: sr.height,
          x: sr.x,
          y: sr.y,
        },
      });
    }
    if (!jobs.length) return false;
    let res: MeasureOutput[];
    try {
      res = await measure(
        jobs.map((j) => j.input),
        { renderer: this.renderer, ...(this.opts.teamId ? { teamId: this.opts.teamId } : {}) },
      );
    } catch (err) {
      this.warn(`texts resized by the layout could not be measured (${(err as Error).message})`);
      for (const j of jobs) this.textsUnmeasured.add(j.id);
      return false;
    }
    let resized = false;
    jobs.forEach((j, i) => {
      const m = res[i];
      if (!m) return;
      for (const w of m.warnings) this.warn(`text ${this.describe(j.id)}: ${w}`);
      const s = this.objects[j.id]!;
      const sr = selrectOf(s);
      const grow = j.input.growType;
      const width = grow === 'auto-width' ? m.width : sr.width;
      const height = grow === 'fixed' ? sr.height : m.height;
      let changedSize = false;
      if (Math.abs(width - sr.width) > EPS || Math.abs(height - sr.height) > EPS) {
        this.resizeTo(j.id, width, height);
        this.textsPending.delete(j.id);
        this.markItemChanged(j.id);
        resized = true;
        changedSize = true;
      }
      // Same size and still-valid position-data: keep it (no churn).
      const hasPd = Array.isArray(s['positionData']) && (s['positionData'] as unknown[]).length > 0;
      if (!changedSize && hasPd && !this.pdStale.has(j.id)) {
        this.measuredKey.set(j.id, key(j.input.growType, selrectOf(s), s));
        return;
      }
      this.pdStale.delete(j.id);
      const now = selrectOf(s);
      const dx = now.x - (j.input.x ?? 0);
      const dy = now.y - (j.input.y ?? 0);
      this.patch(j.id, {
        positionData: (m.positionData as Rec[]).map((e) => ({
          ...e,
          x: Number(e['x']) + dx,
          y: Number(e['y']) + dy,
        })),
      });
      this.textsUnmeasured.delete(j.id);
      this.measuredKey.set(j.id, key(grow, now, s));
    });
    return resized;
  }

  /**
   * Texts the plan edited and left without position-data: measured first
   * when a measurer is given (auto texts may change size). Without one they
   * are left as the plan left them: their box did not change here. `force`
   * replaces the position-data even when the measured size is unchanged.
   */
  queueText(id: Uuid, force = false): void {
    if (this.objects[id]?.type !== 'text' || !this.opts.measureText) return;
    this.textsPending.add(id);
    // re-measure even when the size holds: the stored position-data may be stale
    if (force) this.pdStale.add(id);
  }

  // -------------------------------------------------------------------- run

  /** x / y / width / height of every shape (the floor passes compare them). */
  private geometry(): Map<Uuid, number[]> {
    const g = new Map<Uuid, number[]>();
    for (const [id, o] of Object.entries(this.objects))
      g.set(id as Uuid, [Number(o['x']), Number(o['y']), Number(o['width']), Number(o['height'])]);
    return g;
  }

  private geometryMoved(before: Map<Uuid, number[]>): boolean {
    for (const [id, now] of this.geometry()) {
      const was = before.get(id);
      if (!was || now.some((v, k) => Math.abs(v - was[k]!) > EPS)) return true;
    }
    return false;
  }

  /**
   * Lay out until nothing is dirty and measure the texts that resized, in
   * phases. Returns true when it gave up (a round limit, with a warning).
   */
  private async settle(): Promise<boolean> {
    // CLJS: a fill board's content lays its parent out again (bounded per
    // board above), which takes rounds of its own
    const max = this.opts.maxRounds ?? (this.renderer === 'svg' ? 200 : 24);
    const maxPhases = 12;
    for (let phases = 0; ; ) {
      // One phase: lay out until nothing is dirty, then measure the texts it
      // resized. Rounds count per phase (a deep tree needs one per level).
      let rounds = 0;
      while (this.dirty.size) {
        if (++rounds > max) {
          this.warn(
            `layout did not settle after ${max} rounds (boards ${[...new Set([...this.dirty].map((d) => this.describe(d)))].join(', ')} kept changing); the result may differ from Penpot's`,
          );
          this.dirty.clear();
          return true;
        }
        const batch = [...this.dirty].sort((a, b) => this.depth(b) - this.depth(a));
        this.dirty.clear();
        for (const id of batch) this.layoutOnce(id);
      }
      const resized = await this.measurePending();
      if (!resized && this.dirty.size === 0) return false;
      if (++phases >= maxPhases) {
        this.warn(
          `layout and text measurement did not settle after ${maxPhases} passes; the result may differ from Penpot's`,
        );
        return false;
      }
    }
  }

  async run(seeds: Iterable<Uuid>): Promise<void> {
    for (const s of seeds) this.markDirty(s);
    // texts the plan edited go first: their size feeds the layout
    await this.measurePending();
    let stuck = await this.settle();
    // CLJS: a board given a content floor settled on the larger state of its
    // swing, but that state was picked within this run: a fresh layout of
    // every board from it can still move a little. Lay them all out again,
    // the way the next write would, until nothing moves, so the next write
    // keeps this result.
    for (let pass = 0; !stuck && this.contentFloor.size && pass < MAX_FLOOR_PASSES; pass++) {
      const before = this.geometry();
      this.contentSeen.clear();
      this.contentFloor.clear();
      for (const id of this.laidOut) this.dirty.add(id);
      stuck = await this.settle();
      if (!this.geometryMoved(before)) break;
    }
    if (this.skipped.size) {
      this.warn(
        `${this.skipped.size === 1 ? 'board' : 'boards'} ${[...this.skipped].map((b) => this.describe(b)).join(', ')} ${this.skipped.size === 1 ? 'has' : 'have'} a skewed transform: not re-laid out (Penpot does it on the next edit in the editor)`,
      );
    }
    // Texts whose box changed and could not be measured: their old
    // position-data would draw the old lines.
    for (const id of this.textsUnmeasured) {
      const s = this.objects[id];
      if (s && s['positionData']) this.patch(id, { positionData: null });
    }
    if (this.textsUnmeasured.size) {
      this.warn(
        `${this.textsUnmeasured.size} text(s) resized by the layout were not re-measured (no text measurer): their line layout (position-data) is cleared and Penpot recomputes it when the page is opened`,
      );
    }
  }
}
