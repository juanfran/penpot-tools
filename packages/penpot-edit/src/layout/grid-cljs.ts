/**
 * Grid layout solver, CLJS rules: what the editor computes and saves when it
 * runs the SVG renderer (see `client/editor-renderer.ts`). Same input and output as
 * {@link solveGrid} (`grid.ts`, the WASM rules and the default).
 *
 * Spec: `common/geom/shapes/grid_layout/{layout_data,positions,bounds}.cljc`
 * and `min_size_layout.cljc` (read, re-implemented). Where it differs from
 * the WASM grid (all mirrored):
 *
 * - a child sizes its auto / flex track with its margins, and a fill flex /
 *   grid board with its content size (`child-min-width` strict);
 * - spans over auto tracks allocate in two passes (tracks no other span
 *   took first), and the span is clamped to the second-to-last track (a
 *   span reaching the last track leaves it out); spans over a flex track
 *   give each flex track its share of the fr of the span;
 * - the fr unit is the free space over the frs (a flex track below 1fr
 *   counts as 1), lowered on the tracks it overflows until they keep their
 *   content size; a hugging axis uses the largest `size / fr`;
 * - `stretch` grows auto tracks only when stored (nil is `start`);
 *   `space-evenly` / `space-around` / `space-between` widen the gaps;
 *   `center` / `end` place the tracks in the padded box;
 * - a child is placed by the cell's align/justify-self or the board's
 *   align/justify-items: `end` keeps the end margin; `center` shifts by half
 *   the horizontal margins but by the whole vertical ones;
 * - a hugging grid takes its tracks and gaps plus the stored paddings
 *   p1..p4, then is laid out again at that size.
 *
 * Penpot 2.21 (`v221`): the hug reads the paddings by type, as the layout
 * does, and keeps the board's own min / max (the axes they change are laid
 * out as fixed ones); percent tracks of a hugging axis are `auto`; `center`
 * shifts by half the vertical margins too.
 */
import type { Sides } from './props.ts';
import { clampOwn, MIN_SIZE, type Box, type LayoutResult, type Placed } from './flex.ts';
import type { GridCell, GridChild, GridInput, TrackType } from './grid.ts';
import { clamp, cljsLayoutMin, ctlMax, ctlMin, withPlaced } from './flex-cljs.ts';

interface Track {
  type: TrackType;
  value: number;
  size: number;
  max: number;
  /** Offset of the track's start from the board's top-left. */
  start: number;
}

const clampI = (v: number, n: number) => clamp(v, 0, n - 1);

/** `grid-layout.layout-data/child-min-width`: the strict min plus the margins. */
function childMin(column: boolean, c: GridChild): number {
  const m = column ? c.margin.left + c.margin.right : c.margin.top + c.margin.bottom;
  return m + cljsLayoutMin(c, column, true);
}

function cellsByShape(input: GridInput): Map<string, GridCell> {
  const out = new Map<string, GridCell>();
  for (const cell of input.cells) {
    for (const s of cell.shapes ?? (cell.shape ? [cell.shape] : [])) out.set(s, cell);
  }
  return out;
}

interface Data {
  cols: Track[];
  rows: Track[];
  colGap: number;
  rowGap: number;
}

function layoutData(input: GridInput, box: Box): Data {
  const p = input.props;
  const W = box.width - p.padding.left - p.padding.right;
  const H = box.height - p.padding.top - p.padding.bottom;
  const byId = new Map(input.children.map((c) => [c.id, c]));
  const shapeCells = cellsByShape(input);
  const placed = input.children.filter((c) => shapeCells.has(c.id));

  const init = (total: number, defs: GridInput['columns'], hug: boolean): Track[] =>
    defs.map((def) => {
      // 2.21: a percentage of a size its own content gives would depend on itself
      const t =
        input.v221 && hug && def.type === 'percent' ? { ...def, type: 'auto' as const } : def;
      const [s, m] =
        t.type === 'percent'
          ? [(total * t.value) / 100, (total * t.value) / 100]
          : t.type === 'fixed'
            ? [t.value, t.value]
            : [MIN_SIZE, Infinity];
      return { type: t.type, value: t.value, size: s, max: m, start: 0 };
    });
  const cols = init(W, input.columns, input.autoW);
  const rows = init(H, input.rows, input.autoH);

  const spanOf = (column: boolean, cell: GridCell): [number, number] =>
    column ? [cell.column, cell.columnSpan] : [cell.row, cell.rowSpan];

  // set-auto-base-size
  for (const column of [true, false]) {
    const tracks = column ? cols : rows;
    for (const c of placed) {
      const cell = shapeCells.get(c.id)!;
      const [pos, span] = spanOf(column, cell);
      const t = tracks[pos - 1];
      if (span !== 1 || !t || (t.type !== 'flex' && t.type !== 'auto')) continue;
      t.size = Math.max(t.size, childMin(column, c));
    }
  }

  // the cells with their first shape, once per shape (Penpot's `(vals shape-cells)`)
  const cells = [...shapeCells.values()];
  const firstChild = (cell: GridCell) => {
    const sid = (cell.shapes ?? (cell.shape ? [cell.shape] : []))[0];
    return sid ? byId.get(sid) : undefined;
  };
  const toAllocate = (column: boolean, cell: GridCell, c: GridChild) =>
    childMin(column, c) - (column ? p.columnGap : p.rowGap) * (spanOf(column, cell)[1] - 1);
  const hasFlex = (tracks: Track[], column: boolean, cell: GridCell) => {
    const [pos, span] = spanOf(column, cell);
    const from = clampI(pos - 1, tracks.length);
    const to = clampI(pos - 1 + span, tracks.length);
    return tracks.slice(from, to).some((t) => t.type === 'flex');
  };
  const bySpanDesc = (column: boolean) => (a: GridCell, b: GridCell) =>
    spanOf(column, b)[1] - spanOf(column, a)[1];

  // set-auto-multi-span
  for (const column of [true, false]) {
    const tracks = column ? cols : rows;
    if (!tracks.length) continue;
    const allocated = new Map<number, number>();
    const allocate = (list: number[], amount: number): number => {
      let left = amount;
      for (let i = 0; i < list.length; i++) {
        const idx = list[i]!;
        const t = tracks[idx]!;
        const old = allocated.get(idx) ?? MIN_SIZE;
        const v = t.type === 'auto' ? Math.max(old, left / (list.length - i), t.size) : t.size;
        if (t.type === 'auto') allocated.set(idx, v);
        left -= v;
      }
      return left;
    };
    for (const cell of cells
      .filter((cell) => spanOf(column, cell)[1] > 1 && !hasFlex(tracks, column, cell))
      .sort(bySpanDesc(column))) {
      const c = firstChild(cell);
      if (!c) continue;
      const [pos, span] = spanOf(column, cell);
      const from = clampI(pos - 1, tracks.length);
      const to = clampI(pos - 1 + span, tracks.length);
      let amount = toAllocate(column, cell, c);
      const autos: number[] = [];
      for (let i = from; i < to; i++) {
        if (tracks[i]!.type === 'auto') autos.push(i);
        else amount -= tracks[i]!.size;
      }
      const fresh = autos.filter((i) => !allocated.has(i));
      const left = allocate(fresh, Math.max(amount, 0));
      allocate(autos, Math.max(left, 0));
    }
    tracks.forEach((t, i) => (t.size = Math.max(t.size, allocated.get(i) ?? 0)));
  }

  const nofr = (tracks: Track[]) =>
    tracks.filter((t) => t.type !== 'flex').reduce((s, t) => s + t.size, 0);
  const frs = (tracks: Track[]) =>
    tracks.filter((t) => t.type === 'flex').reduce((s, t) => s + Math.max(1, t.value), 0);
  const colNofr = nofr(cols);
  const rowNofr = nofr(rows);
  const colFrs = frs(cols);
  const rowFrs = frs(rows);

  // set-flex-multi-span
  for (const column of [true, false]) {
    const tracks = column ? cols : rows;
    if (!tracks.length) continue;
    const alloc = new Map<number, number>();
    for (const cell of cells
      .filter((cell) => spanOf(column, cell)[1] > 1 && hasFlex(tracks, column, cell))
      .sort(bySpanDesc(column))) {
      const c = firstChild(cell);
      if (!c) continue;
      const [pos, span] = spanOf(column, cell);
      const from = pos - 1;
      const to = pos - 1 + span;
      if (from < 0 || to > tracks.length) continue;
      let amount = toAllocate(column, cell, c);
      let totalFr = 0;
      const flex: number[] = [];
      for (let i = from; i < to; i++) {
        const t = tracks[i]!;
        if (t.type === 'flex') {
          totalFr += t.value;
          flex.push(i);
        } else amount -= t.size;
      }
      amount = Math.max(amount, 0);
      const frValue = amount / totalFr;
      for (const idx of flex) {
        const t = tracks[idx]!;
        const old = alloc.get(idx) ?? MIN_SIZE;
        alloc.set(idx, Math.max(frValue * t.value, old, t.size));
      }
    }
    tracks.forEach((t, i) => (t.size = Math.max(t.size, alloc.get(i) ?? 0)));
  }

  const colTotalGap = p.columnGap * (cols.length - 1);
  const rowTotalGap = p.rowGap * (rows.length - 1);
  const frColSpace = Math.max(0, W - (colNofr + colTotalGap));
  const frRowSpace = Math.max(0, H - (rowNofr + rowTotalGap));
  const minFr = (tracks: Track[]) =>
    tracks.reduce(
      (m, t) => (t.type === 'flex' && t.value > 0 ? Math.max(m, t.size / t.value) : m),
      MIN_SIZE,
    );
  const finite = (v: number) => (Number.isFinite(v) ? v : 0);
  const colFr = input.autoW ? minFr(cols) : finite(frColSpace / colFrs);
  const rowFr = input.autoH ? minFr(rows) : finite(frRowSpace / rowFrs);
  setFrValue(cols, colFr, input.autoW);
  setFrValue(rows, rowFr, input.autoH);

  // stretch auto tracks
  const total = (tracks: Track[]) => tracks.reduce((s, t) => s + t.size, 0);
  const stretch = (tracks: Track[], space: number) => {
    const autos = tracks.filter((t) => t.type === 'auto').length;
    const add = autos === 0 ? 0 : space / autos;
    for (const t of tracks) if (t.type === 'auto') t.size = Math.min(t.size + add, t.max);
  };
  if (p.justifyContent === 'stretch')
    stretch(cols, Math.max(0, input.autoW ? 0 : W - (total(cols) + colTotalGap)));
  if (p.alignContent === 'stretch')
    stretch(rows, Math.max(0, input.autoH ? 0 : H - (total(rows) + rowTotalGap)));

  const colTotal = total(cols);
  const rowTotal = total(rows);
  const spacedGap = (auto: boolean, mode: string, gap: number, space: number, n: number) =>
    auto
      ? gap
      : mode === 'space-evenly'
        ? Math.max(gap, space / (n + 1))
        : mode === 'space-around'
          ? Math.max(gap, input.v221 && n === 0 ? gap : space / n)
          : mode === 'space-between'
            ? Math.max(gap, n === 1 ? gap : space / (n - 1))
            : gap;
  const colGap = spacedGap(input.autoW, p.justifyContent, p.columnGap, W - colTotal, cols.length);
  const rowGap = spacedGap(input.autoH, p.alignContent, p.rowGap, H - rowTotal, rows.length);

  let sx = p.padding.left;
  let sy = p.padding.top;
  if (!input.autoW) {
    if (p.justifyContent === 'end') sx += W - (colTotal + colTotalGap);
    if (p.justifyContent === 'center') sx += (W - (colTotal + colTotalGap)) / 2;
    if (p.justifyContent === 'space-around') sx += colGap / 2;
    if (p.justifyContent === 'space-evenly') sx += colGap;
  }
  if (!input.autoH) {
    if (p.alignContent === 'end') sy += H - (rowTotal + rowTotalGap);
    if (p.alignContent === 'center') sy += (H - (rowTotal + rowTotalGap)) / 2;
    if (p.alignContent === 'space-around') sy += rowGap / 2;
    if (p.alignContent === 'space-evenly') sy += rowGap;
  }
  for (const t of cols) {
    t.start = sx;
    sx += t.size + colGap;
  }
  for (const t of rows) {
    t.start = sy;
    sy += t.size + rowGap;
  }
  return { cols, rows, colGap, rowGap };
}

/** `set-fr-value`: each flex track gets `fr × value`, the overflow taken back from the others. */
function setFrValue(tracks: Track[], fr: number, auto: boolean): void {
  const flex = tracks.map((t, i) => [i, t] as const).filter(([, t]) => t.type === 'flex');
  const assign = new Map<number, number>();
  for (let guard = 0; guard < 1000; guard++) {
    let pending = 0;
    let freeFrs = 0;
    for (const [i, t] of flex) {
      const current = assign.get(i) ?? fr * t.value;
      const full = current <= t.size;
      if (full) pending += t.size - current;
      else freeFrs += t.value;
      assign.set(i, full ? t.size : current);
    }
    if (auto || freeFrs === 0 || Math.abs(pending) < 1e-4) break;
    const delta = pending / freeFrs;
    for (const [i, t] of flex) {
      const current = assign.get(i)!;
      if (!(current <= t.size)) assign.set(i, current - delta * t.value);
    }
  }
  for (const [i, v] of assign) tracks[i]!.size = Math.max(tracks[i]!.size, v);
}

function place(input: GridInput, box: Box): { placed: Placed[]; data: Data } {
  const data = layoutData(input, box);
  const { cols, rows, colGap, rowGap } = data;
  const p = input.props;
  const shapeCells = cellsByShape(input);
  const out: Placed[] = [];
  for (const child of input.children) {
    const cell = shapeCells.get(child.id);
    if (!cell) continue;
    const c0 = cell.column - 1;
    const r0 = cell.row - 1;
    const c1 = c0 + cell.columnSpan;
    const r1 = r0 + cell.rowSpan;
    if (c0 < 0 || r0 < 0 || c1 > cols.length || r1 > rows.length || c1 <= c0 || r1 <= r0) continue;
    const span = (ts: Track[], a: number, b: number, gap: number) =>
      ts.slice(a, b).reduce((s, t) => s + t.size, 0) + gap * (b - a - 1);
    const cx = box.x + cols[c0]!.start;
    const cy = box.y + rows[r0]!.start;
    const cw = span(cols, c0, c1, colGap);
    const ch = span(rows, r0, r1, rowGap);
    const m = child.margin;
    let width = child.box.width;
    if (child.hFill) {
      const [min, max] = [ctlMin(true, child.minW), ctlMax(true, child.maxW)];
      width = clamp(Math.max(cw - m.left - m.right, MIN_SIZE), min, max);
    }
    let height = child.box.height;
    if (child.vFill) {
      const [min, max] = [ctlMin(true, child.minH), ctlMax(true, child.maxH)];
      height = clamp(Math.max(ch - m.top - m.bottom, MIN_SIZE), min, max);
    }
    const self = (v: string | undefined) => (v && v !== 'auto' ? v : undefined);
    const justify = self(cell.justifySelf) ?? p.justifyItems;
    const align = self(cell.alignSelf) ?? p.alignItems;
    const x =
      justify === 'end'
        ? cx + cw - m.right - width
        : justify === 'center'
          ? cx + cw / 2 + m.left / 2 - m.right / 2 - width / 2
          : cx + m.left;
    const y =
      align === 'end'
        ? cy + ch - m.bottom - height
        : align === 'center'
          ? cy + ch / 2 + (m.top - m.bottom) / (input.v221 ? 2 : 1) - height / 2
          : cy + m.top;
    out.push({ id: child.id, x, y, width, height });
  }
  return { placed: out, data };
}

export interface CljsGridInput extends GridInput {
  /** The paddings the hug adds: p1..p4 as stored up to 2.20, the layout's own in 2.21. */
  storedPadding: Sides;
}

/** `layout-content-bounds`: tracks, gaps and the stored paddings (null without tracks). */
function contentSize(
  data: Data,
  pad: CljsGridInput['storedPadding'],
): { width: number; height: number } | null {
  const { cols, rows } = data;
  if (!cols.length && !rows.length) return null;
  const ext = (ts: Track[]) =>
    ts.length
      ? Math.max(...ts.map((t) => t.start + t.size)) - Math.min(...ts.map((t) => t.start))
      : 0;
  return {
    width: ext(cols) + pad.left + pad.right,
    height: ext(rows) + pad.top + pad.bottom,
  };
}

/** The size a grid's content needs (`calc-layout-data` with `auto?`): a fill grid child's min. */
export function cljsGridContentSize(input: CljsGridInput): { width: number; height: number } {
  const data = layoutData({ ...input, autoW: true, autoH: true }, input.box);
  return contentSize(data, input.storedPadding) ?? input.box;
}

export function solveGridCljs(input: CljsGridInput): LayoutResult {
  const first = place(input, input.box);
  let { placed } = first;
  let width = input.box.width;
  let height = input.box.height;
  const inFlow = input.children.length > 0;
  if ((input.autoW || input.autoH) && inFlow) {
    // the hug is measured on the laid-out children, then the grid is laid out again
    const boxes = new Map(placed.map((q) => [q.id, q]));
    const again = { ...input, children: input.children.map((c) => withPlaced(c, boxes)) };
    const size = contentSize(layoutData(again, input.box), input.storedPadding);
    let { autoW, autoH } = input;
    if (size) {
      const own = input.v221 ? (input.own ?? {}) : {};
      if (autoW) width = clampOwn(size.width, own.minW, own.maxW);
      if (autoH) height = clampOwn(size.height, own.minH, own.maxH);
      autoW &&= Math.abs(width - size.width) <= MIN_SIZE;
      autoH &&= Math.abs(height - size.height) <= MIN_SIZE;
    }
    placed = place({ ...again, autoW, autoH }, { ...input.box, width, height }).placed;
  }
  return { children: placed, width, height };
}
