/**
 * Flex layout solver, CLJS rules: what the editor computes and saves when it
 * runs the SVG renderer (no `render-wasm/v1`: the default for a profile,
 * see `client/editor-renderer.ts`). Same input and output as {@link solveFlex}; the WASM
 * solver (`flex.ts`) is the default.
 *
 * Spec: `common/geom/shapes/flex_layout/{layout_data,positions,modifiers,
 * bounds}.cljc` and `min_size_layout.cljc` (read, re-implemented). Where it
 * differs from the WASM layout (all mirrored, checked with the oracle):
 *
 * - children order is the same (last of `shapes` first, reverse: first
 *   first);
 * - `justify-content: center` / `end` place the line in the padded box
 *   (uneven paddings shift it);
 * - `align-self: start` overrides `align-items` (WASM falls back);
 *   `align-items: stretch` (and a nil one) aligns nothing: the cross margin
 *   start is not added;
 * - a line's main size is its children's min sizes, grown up to their max
 *   sizes into the padded space minus gaps; fill children grow by equal
 *   shares from their min (`distribute-space`), capped by their max;
 * - lines wrap only when the next child's min size (and the gaps, counting
 *   the outer ones of `space-around` / `space-evenly`) goes past the main
 *   space by more than 0.5;
 * - the cross size of the lines is the tallest child unless
 *   `align-content` is `stretch` (or nil), which also stretches a single
 *   nowrap line; fill children across take their line, capped by what is
 *   left of the board;
 * - `space-around` / `space-evenly` put the outer space as a margin on each
 *   child; in a hugging main axis they use the gap there and the hug adds a
 *   gap on both ends;
 * - a hugging board takes the bounding box of its laid-out children (fill
 *   children at their min size, with the editor's shift of the ones after
 *   them, `child-layout-bound-points`), plus the stored paddings p1..p4,
 *   then is laid out again at that size (keeping its top-left corner);
 * - a fill grid board's min size is its grid's content size.
 *
 * Penpot 2.21 (`v221`): the hug reads the paddings by type, as the layout
 * does, and keeps the board's own min / max; the axes they change are then
 * laid out as fixed ones, and one still hugging is measured again.
 */
import {
  clampOwn,
  MIN_SIZE,
  type Box,
  type FlexChild,
  type FlexInput,
  type LayoutResult,
} from './flex.ts';
import type { Placed } from './flex.ts';
import type { Sides } from './props.ts';

/** `mth/close?` precision. */
const CLOSE = 0.001;
const WRAP_SLACK = 0.5;

interface Item {
  c: FlexChild;
  /** Current size along main / cross (the child's box). */
  sizeM: number;
  sizeC: number;
  mMs: number;
  mMe: number;
  mCs: number;
  mCe: number;
  fillM: boolean;
  fillC: boolean;
  /** `child-min-width` (layout data): min of a fill child, else its size. */
  minM: number;
  minC: number;
  /** `ctl/child-max-*` (clamp). */
  ctlMaxC: number;
  /** Max for the line: fill → ctl max, else the size. */
  maxM: number;
  maxC: number;
  /** Size along main after `add-children-resizes`. */
  childM: number;
}

interface Line {
  items: Item[];
  minM: number;
  maxM: number;
  minC: number;
  maxC: number;
  lineM: number;
  lineC: number;
  toBoundC: number;
  /** Main offset of the line start from the padded origin. */
  startM: number;
  /** Cross offset of the line from the padded origin. */
  startC: number;
  marginM: number;
  gapM: number;
}

/** `ctl/child-min-width`: the stored min of a fill child (≥ 0.01), else 0.01. */
export function ctlMin(fill: boolean, v: number | undefined): number {
  return fill && v !== undefined ? Math.max(MIN_SIZE, v) : MIN_SIZE;
}
export function ctlMax(fill: boolean, v: number | undefined): number {
  return fill && v !== undefined ? Math.max(MIN_SIZE, v) : Infinity;
}

/**
 * `min-size-layout/child-min-width` (not strict): a fill grid board's min
 * is at least its grid's content size; any other fill child its stored
 * min; a fixed / hugging one its size.
 */
export function cljsLayoutMin(c: FlexChild, column: boolean, strict: boolean): number {
  const fill = column ? c.hFill : c.vFill;
  const size = column ? c.box.width : c.box.height;
  const min = ctlMin(fill, column ? c.minW : c.minH);
  if (!fill) return size;
  const content = c.content;
  if (content && (content.kind === 'grid' || strict))
    return Math.max(min, column ? content.width : content.height);
  return min;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface Axis {
  row: boolean;
  /** Padded (layout-bounds) sizes. */
  sizeM: number;
  sizeC: number;
  /** Padded origin offsets from the board's top-left. */
  originM: number;
  originC: number;
  gapM: number;
  gapC: number;
  /** Sizing `auto` of the board (`ctl/auto-*`). */
  autoM: boolean;
  autoC: boolean;
}

function axisOf(input: FlexInput, box: Box): Axis {
  const p = input.props;
  const row = p.dir === 'row' || p.dir === 'row-reverse';
  const w = box.width - p.padding.left - p.padding.right;
  const h = box.height - p.padding.top - p.padding.bottom;
  return row
    ? {
        row,
        sizeM: w,
        sizeC: h,
        originM: p.padding.left,
        originC: p.padding.top,
        gapM: p.columnGap,
        gapC: p.rowGap,
        autoM: input.autoW,
        autoC: input.autoH,
      }
    : {
        row,
        sizeM: h,
        sizeC: w,
        originM: p.padding.top,
        originC: p.padding.left,
        gapM: p.rowGap,
        gapC: p.columnGap,
        autoM: input.autoH,
        autoC: input.autoW,
      };
}

function itemOf(c: FlexChild, row: boolean): Item {
  const m = c.margin;
  const [sizeM, sizeC] = row ? [c.box.width, c.box.height] : [c.box.height, c.box.width];
  const [fillM, fillC] = row ? [c.hFill, c.vFill] : [c.vFill, c.hFill];
  const minM = cljsLayoutMin(c, row, false);
  const minC = cljsLayoutMin(c, !row, false);
  const ctlMaxC = ctlMax(fillC, row ? c.maxH : c.maxW);
  return {
    c,
    sizeM,
    sizeC,
    mMs: row ? m.left : m.top,
    mMe: row ? m.right : m.bottom,
    mCs: row ? m.top : m.left,
    mCe: row ? m.bottom : m.right,
    fillM,
    fillC,
    minM,
    minC,
    ctlMaxC,
    maxM: fillM ? ctlMax(fillM, row ? c.maxW : c.maxH) : sizeM,
    maxC: fillC ? ctlMaxC : sizeC,
    childM: minM,
  };
}

/**
 * `distribute-space`: grow `get(item)` from its current value (else its
 * min) towards `bound − minValue` total, in equal shares among the items
 * not yet at their max, capped by their max; again with what is left.
 */
function distributeSpace<T>(
  items: T[],
  get: (t: T) => number | undefined,
  min: (t: T) => number,
  max: (t: T) => number,
  set: (t: T, v: number) => void,
  minValue: number,
  bound: number,
  v221 = false,
): void {
  let toShare = bound - minValue;
  for (let guard = 0; toShare > 0 && guard < 1000; guard++) {
    // an item without a value counts as 0 (2.21: as its min)
    const none = (t: T) => (v221 ? min(t) : 0);
    const n = items.filter((t) => !(Math.abs((get(t) ?? none(t)) - max(t)) <= CLOSE)).length;
    const per = v221 && n === 0 ? 0 : toShare / n;
    let remainder = toShare;
    for (const t of items) {
      const cur = get(t) ?? min(t);
      const mx = max(t);
      const inc = cur + per > mx ? mx - cur : per;
      set(t, cur + inc);
      remainder -= inc;
    }
    if (remainder <= 0 || remainder === toShare) return;
    toShare = remainder;
  }
}

function layoutLines(input: FlexInput, axis: Axis, items: Item[]): Line[] {
  const p = input.props;
  const around = p.justifyContent === 'space-around';
  const evenly = p.justifyContent === 'space-evenly';
  const between = p.justifyContent === 'space-between';
  const wrap = p.wrap && !axis.autoM;
  const contentStretch = p.alignContent === 'stretch';

  // init-layout-lines
  const lines: Line[] = [];
  let cur: Line | undefined;
  for (const it of items) {
    const nextMinM = it.mMs + it.mMe + it.minM;
    const nextMinC = it.mCs + it.mCe + it.minC;
    const nextMaxM = it.mMs + it.mMe + it.maxM;
    const nextMaxC = it.mCs + it.mCe + it.maxC;
    const n = cur?.items.length ?? 0;
    const totalGap = axis.gapM * (n + (evenly ? 2 : around ? 1 : 0));
    const nextLine = (cur?.minM ?? 0) + nextMinM + totalGap;
    if (cur && (!wrap || nextLine < axis.sizeM || Math.abs(nextLine - axis.sizeM) <= WRAP_SLACK)) {
      cur.minM += nextMinM;
      cur.maxM += nextMaxM;
      cur.minC = Math.max(cur.minC, nextMinC);
      cur.maxC = Math.max(cur.maxC, nextMaxC);
      cur.items.push(it);
    } else {
      cur = {
        items: [it],
        minM: nextMinM,
        maxM: nextMaxM,
        minC: nextMinC,
        maxC: nextMaxC,
        lineM: 0,
        lineC: Number.NaN,
        toBoundC: 0,
        startM: 0,
        startC: 0,
        marginM: 0,
        gapM: axis.gapM,
      };
      lines.push(cur);
    }
  }

  // add-lines-positions
  const n = lines.length;
  const totalMinC = lines.reduce((s, l) => s + l.minC, 0);
  const totalMaxC = lines.reduce((s, l) => s + l.maxC, 0);
  const stretchFix =
    contentStretch && !axis.autoC && n > 0 ? (axis.sizeC - axis.gapC * (n - 1) - totalMaxC) / n : 0;
  const restC = axis.sizeC - (n - 1) * axis.gapC;
  for (const l of lines) {
    const k = l.items.length;
    const numGap = evenly ? k + 1 : around ? k : k - 1;
    l.lineM = axis.autoM
      ? l.minM
      : Math.max(l.minM, Math.min(axis.sizeM - axis.gapM * numGap, l.maxM));
  }
  let cross: Array<number | undefined> = lines.map(() => undefined);
  if (totalMinC >= restC || axis.autoC) cross = lines.map((l) => l.minC);
  if (totalMaxC <= restC && !axis.autoC) cross = lines.map((l) => l.maxC + stretchFix);
  if (totalMinC < restC && restC < totalMaxC && !axis.autoC) {
    const holder = lines.map((l, i) => ({ l, v: cross[i] }));
    distributeSpace(
      holder,
      (h) => h.v,
      (h) => h.l.minC,
      (h) => h.l.maxC,
      (h, v) => {
        h.v = v;
      },
      totalMinC,
      restC,
      input.v221,
    );
    cross = holder.map((h) => h.v);
  }
  // a line no rule sized keeps no cross size (nil in Penpot: 0 in arithmetic)
  lines.forEach((l, i) => (l.lineC = cross[i] ?? 0));
  let rest = axis.sizeC;
  for (const l of lines) {
    l.toBoundC = rest;
    rest -= l.lineC + axis.gapC;
  }
  const totalC = lines.reduce((s, l) => s + l.lineC, 0);

  // get-base-line (cross offset of the first line)
  const ai = p.alignItems;
  const ac = p.alignContent;
  const end = p.wrap ? ac === 'end' : ai === 'end';
  const center = p.wrap ? ac === 'center' : ai === 'center';
  const lgap = (n - 1) * axis.gapC;
  const freeGap = axis.sizeC - totalC - lgap;
  const free = axis.sizeC - totalC;
  let base = 0;
  if (center) base += freeGap / 2;
  if (end) base += freeGap;
  if (p.wrap && ac === 'space-around') base += Math.max(lgap, free / n / 2);
  if (p.wrap && ac === 'space-evenly') base += Math.max(lgap, free / (n + 1));
  // get-next-line
  const lineGap = axis.autoC
    ? axis.gapC
    : contentStretch
      ? free / n
      : ac === 'space-between' && !(input.v221 && n < 2)
        ? free / (n - 1)
        : ac === 'space-around'
          ? free / n
          : ac === 'space-evenly'
            ? free / (n + 1)
            : axis.gapC;
  for (const l of lines) {
    const k = l.items.length;
    l.startC = base;
    base += l.lineC + Math.max(axis.gapC, lineGap);
    // get-start-line
    const gaps = axis.gapM * (k - 1);
    l.startM =
      p.justifyContent === 'center'
        ? axis.sizeM / 2 - (l.lineM + gaps) / 2
        : p.justifyContent === 'end'
          ? axis.sizeM - (l.lineM + gaps)
          : 0;
    // add-line-spacing
    const space = axis.sizeM - l.lineM;
    l.marginM =
      evenly && !axis.autoM
        ? Math.max(axis.gapM, space / (k + 1))
        : around && !axis.autoM
          ? Math.max(axis.gapM, space / k) / 2
          : (evenly || around) && axis.autoM
            ? axis.gapM
            : 0;
    l.gapM = evenly
      ? 0
      : around && axis.autoM
        ? 0
        : around
          ? Math.max(axis.gapM, space / k) / 2
          : between && !axis.autoM && k > 1
            ? Math.max(axis.gapM, space / (k - 1))
            : axis.gapM;
    // add-children-resizes
    distributeSpace(
      l.items,
      (it) => it.childM,
      (it) => it.minM,
      (it) => it.maxM,
      (it, v) => {
        it.childM = v;
      },
      l.minM,
      l.lineM,
      input.v221,
    );
  }
  return lines;
}

function crossAlign(input: FlexInput, it: Item): 'start' | 'center' | 'end' | undefined {
  const s = it.c.alignSelf;
  if (s === 'start' || s === 'center' || s === 'end') return s;
  const a = input.props.alignItems;
  return a === 'start' || a === 'center' || a === 'end' ? a : undefined;
}

/** One layout of the children in `box` (no hugging). */
function place(input: FlexInput, box: Box): { placed: Placed[]; axis: Axis } {
  const axis = axisOf(input, box);
  const items = input.children.map((c) => itemOf(c, axis.row));
  const lines = layoutLines(input, axis, items);
  const placed: Placed[] = [];
  for (const l of lines) {
    let start = l.startM;
    for (const it of l.items) {
      // fill-modifiers
      const sizeM = it.fillM ? Math.max(it.childM, MIN_SIZE) : it.sizeM;
      let sizeC = it.sizeC;
      if (it.fillC) {
        const lc = Math.min(l.lineC, l.toBoundC);
        sizeC = clamp(Math.max(lc - it.mCs - it.mCe, MIN_SIZE), it.minC, it.ctlMaxC);
      }
      // get-child-position
      const mainPos = start + it.mMs + l.marginM;
      const align = crossAlign(input, it);
      const crossPos =
        l.startC +
        (align === 'start'
          ? it.mCs
          : align === 'center'
            ? -sizeC / 2 + l.lineC / 2 + (it.mCs - it.mCe) / 2
            : align === 'end'
              ? -sizeC + l.lineC - it.mCe
              : 0);
      start += sizeM + l.gapM + it.mMs + it.mMe + l.marginM;
      const m = axis.originM + mainPos;
      const c = axis.originC + crossPos;
      placed.push(
        axis.row
          ? { id: it.c.id, x: box.x + m, y: box.y + c, width: sizeM, height: sizeC }
          : { id: it.c.id, x: box.x + c, y: box.y + m, width: sizeC, height: sizeM },
      );
    }
  }
  return { placed, axis };
}

/**
 * `layout-content-bounds`: the box a hugging board takes around `boxes`
 * (its children laid out, in `input.children` order), as offsets from the
 * board's top-left: fill children count at their min size and shift the
 * ones after them back (`child-layout-bound-points`), margins and the stored
 * paddings around. `null` when no child counts. Penpot carries that shift
 * over to the next wrap lines, which makes the content follow the board's
 * own size; `perLine` starts it again on each line (the content used as a
 * min: docs/penpot-deviations.md), the hug keeps Penpot's rule.
 */
export function cljsFlexContentBounds(
  input: FlexInput,
  boxes: ReadonlyMap<string, Box>,
  stored: Sides,
  perLine = false,
): Box | null {
  const p = input.props;
  const row = p.dir === 'row' || p.dir === 'row-reverse';
  const ai = p.alignItems;
  const vCenter = row && ai === 'center';
  const vEnd = row && ai === 'end';
  const vStart = row && ai === 'start';
  const hCenter = !row && ai === 'center';
  const hEnd = !row && ai === 'end';
  const hStart = !row && ai === 'start';
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  let cx = 0;
  let cy = 0;
  let any = false;
  // the wrap line of each child, as the layout breaks them in the board's
  // box (not read from where the children sit: margins and reversed
  // directions overlap them)
  const lineOf = new Map<string, number>();
  if (perLine && p.wrap) {
    const axis = axisOf(input, input.box);
    const items = input.children.map((c) => itemOf(c, axis.row));
    layoutLines(input, axis, items).forEach((l, i) => {
      for (const it of l.items) lineOf.set(it.c.id, i);
    });
  }
  let line: number | undefined;
  for (const c of input.children) {
    const b = boxes.get(c.id);
    if (!b) continue;
    any = true;
    const l = lineOf.get(c.id);
    if (l !== line) {
      line = l;
      cx = 0;
      cy = 0;
    }
    let bx1: number;
    let by1: number;
    let bx2: number;
    let by2: number;
    if (c.hFill || c.vFill) {
      const minW = Math.max(cljsLayoutMin(c, true, false), MIN_SIZE);
      const minH = Math.max(cljsLayoutMin(c, false, false), MIN_SIZE);
      const px = b.x + (hCenter ? b.width / 2 : hEnd ? b.width : 0) + cx;
      const py = b.y + (vCenter ? b.height / 2 : vEnd ? b.height : 0) + cy;
      const pts: Array<[number, number]> = [
        [px, py],
        [px + MIN_SIZE, py],
        [px, py + MIN_SIZE],
      ];
      if (!row) pts.push([px, py + minH]);
      if (row) pts.push([px + minW, py]);
      if (hStart) pts.push([px + minW, py]);
      if (hCenter) pts.push([px + minW / 2, py], [px - minW / 2, py]);
      if (hEnd) pts.push([px - minW, py]);
      if (vStart) pts.push([px, py + minH]);
      if (vCenter) pts.push([px, py + minH / 2], [px, py - minH / 2]);
      if (vEnd) pts.push([px, py - minH]);
      if (row && c.hFill) cx -= b.width + minW;
      if (!row && c.vFill) cy -= b.height + minH;
      bx1 = Math.min(...pts.map((q) => q[0]));
      bx2 = Math.max(...pts.map((q) => q[0]));
      by1 = Math.min(...pts.map((q) => q[1]));
      by2 = Math.max(...pts.map((q) => q[1]));
    } else {
      bx1 = b.x + cx;
      by1 = b.y + cy;
      bx2 = bx1 + b.width;
      by2 = by1 + b.height;
    }
    const m = c.margin;
    x1 = Math.min(x1, bx1 - m.left);
    y1 = Math.min(y1, by1 - m.top);
    x2 = Math.max(x2, bx2 + m.right);
    y2 = Math.max(y2, by2 + m.bottom);
  }
  if (!any) return null;
  const j = p.justifyContent;
  const spaced = j === 'space-evenly' || j === 'space-around';
  const contentEvenly = p.alignContent === 'space-evenly';
  const rowPad = (!row && spaced) || (row && contentEvenly) ? p.rowGap : 0;
  const colPad = (row && spaced) || (!row && contentEvenly) ? p.columnGap : 0;
  x1 -= stored.left + colPad;
  x2 += stored.right + colPad;
  y1 -= stored.top + rowPad;
  y2 += stored.bottom + rowPad;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export interface CljsFlexInput extends FlexInput {
  /** The paddings the hug adds: p1..p4 as stored up to 2.20, the layout's own in 2.21. */
  storedPadding: Sides;
}

export function solveFlexCljs(input: CljsFlexInput): LayoutResult {
  const first = place(input, input.box);
  let { placed } = first;
  let width = input.box.width;
  let height = input.box.height;
  let { autoW, autoH } = input;
  // up to 2.20 the hug is measured once; 2.21 measures an axis that still
  // hugs again once the other one was fixed by its min / max
  for (let pass = 0; pass < 2 && (autoW || autoH) && input.children.length > 0; pass++) {
    const boxes = new Map(placed.map((q) => [q.id, q as Box]));
    const now = { ...input, autoW, autoH };
    const content = cljsFlexContentBounds(now, boxes, input.storedPadding);
    if (!content) break;
    const [oldW, oldH] = [width, height];
    const own = input.v221 ? (input.own ?? {}) : {};
    if (autoW) width = clampOwn(content.width, own.minW, own.maxW);
    if (autoH) height = clampOwn(content.height, own.minH, own.maxH);
    const fixW = autoW && Math.abs(width - content.width) > MIN_SIZE;
    const fixH = autoH && Math.abs(height - content.height) > MIN_SIZE;
    if (width === oldW && height === oldH && !fixW && !fixH) break;
    // a wrapping board fixed on its main axis can break into more lines: its
    // cross axis is measured again on them
    const row = input.props.dir.startsWith('row');
    const wraps = input.props.wrap && (row ? fixW : fixH);
    if (fixW && !(wraps && !row)) autoW = false;
    if (fixH && !(wraps && row)) autoH = false;
    // the board resized (top-left kept), then laid out again
    placed = place(
      { ...now, autoW, autoH, children: input.children.map((c) => withPlaced(c, boxes)) },
      { ...input.box, width, height },
    ).placed;
    if (!fixW && !fixH) break;
  }
  return { children: placed, width, height };
}

/** The child as the first layout left it (its fill sizes applied). */
export function withPlaced<C extends { id: string; box: Box }>(
  c: C,
  boxes: ReadonlyMap<string, Box>,
): C {
  const b = boxes.get(c.id);
  return b ? { ...c, box: { x: b.x, y: b.y, width: b.width, height: b.height } } : c;
}
