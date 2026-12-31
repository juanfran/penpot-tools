/**
 * Grid layout solver: track sizes, cell boxes, child positions and fill
 * sizes, and the board's size when it hugs. Pure; boxes in the board's axes.
 *
 * Spec: the editor's WASM grid (render-wasm `shapes/modifiers/grid_layout.rs`;
 * read, re-implemented), what the workspace saves with the WebGL renderer
 * (`render-wasm/v1`); the SVG renderer's CLJS grid is `grid-cljs.ts`
 * (`client/editor-renderer.ts` picks). Notable rules (all mirrored):
 *
 * - tracks start at their fixed / percent size (percent of the padded
 *   size), `auto` and `flex` ones at 0.01 and grow to their single-span
 *   children (fill children count with their min size; margins do not);
 * - spans over auto tracks share what the tracks lack equally; spans over a
 *   flex track give each flex track `(child − gaps − other tracks) / frs`;
 * - the `fr` unit is the free space over the total frs, raised until every
 *   flex track at least keeps its content size; a hugging axis uses the
 *   largest `size / fr` instead;
 * - `stretch` (the default justify/align content) grows auto tracks into the
 *   free space; `space-evenly` is laid out as `start`;
 * - a child is placed in its cell by its cell's align/justify-self or the
 *   board's align/justify-items; `end` adds the end margin (as the editor
 *   does); fill children take the cell minus margins, clamped to min/max.
 *
 * Penpot 2.21 (`v221`) lays grids out closer to CSS:
 *
 * - a child sizes its tracks with its margins, a fill grid child at least
 *   with the size its own content needs (`gridContentSize`);
 * - percent tracks of a hugging axis are `auto`; a 0fr track takes nothing;
 * - `center` centres the child with its margins and `end` keeps its end
 *   margin; `space-between` with one track is `start`;
 * - a hugging grid keeps its own min / max: the tracks of an axis they
 *   change are sized again in that size, the others only placed again.
 */
import type { AlignItems, ContainerProps } from './props.ts';
import {
  clampOwn,
  MIN_SIZE,
  type Box,
  type FlexChild,
  type LayoutResult,
  type Placed,
  type SizeBounds,
} from './flex.ts';

export type TrackType = 'fixed' | 'percent' | 'flex' | 'auto';

export interface GridTrack {
  type: TrackType;
  value: number;
}

export interface GridCell {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
  alignSelf?: string;
  justifySelf?: string;
  /** First shape of the cell, if any. */
  shape?: string;
  /** CLJS solver: every shape of the cell (`shape-cells`). */
  shapes?: string[];
}

export type GridChild = Omit<FlexChild, 'alignSelf'>;

export interface GridInput {
  box: Box;
  /** The file is in the 2.21 format (`isPenpot221File`): lay out as that version. */
  v221?: boolean;
  /** 2.21: the board's own min / max, kept on the axes it hugs. */
  own?: SizeBounds;
  props: ContainerProps;
  autoW: boolean;
  autoH: boolean;
  columns: GridTrack[];
  rows: GridTrack[];
  cells: GridCell[];
  /** Children placed by the grid (every child, hidden ones included; not absolute). */
  children: GridChild[];
}

interface Track {
  type: TrackType;
  value: number;
  size: number;
  max: number;
  start: number;
  end: number;
}

function minSize(column: boolean, c: GridChild, v221: boolean): number {
  if (v221) {
    const m = column ? c.margin.left + c.margin.right : c.margin.top + c.margin.bottom;
    const content = c.content && (column ? c.content.width : c.content.height);
    return (
      m + Math.max(minSize(column, c, false), (column ? c.hFill : c.vFill) ? (content ?? 0) : 0)
    );
  }
  if (column && c.hFill) return c.minW ?? MIN_SIZE;
  if (!column && c.vFill) return c.minH ?? MIN_SIZE;
  return column ? c.box.width : c.box.height;
}

function span(column: boolean, cell: GridCell): [number, number] {
  return column
    ? [cell.column - 1, cell.column + cell.columnSpan - 1]
    : [cell.row - 1, cell.row + cell.rowSpan - 1];
}

/** The tracks of an axis sized (not placed: {@link anchorTracks}). `auto`: by their content. */
function sizeTracks(
  column: boolean,
  input: GridInput,
  byId: Map<string, GridChild>,
  box: Box = input.box,
  auto: boolean = column ? input.autoW : input.autoH,
): Track[] {
  const { props: p } = input;
  const v221 = !!input.v221;
  const size = column
    ? box.width - p.padding.left - p.padding.right
    : box.height - p.padding.top - p.padding.bottom;
  const defs = column ? input.columns : input.rows;
  const gap = column ? p.columnGap : p.rowGap;

  const tracks: Track[] = defs.map((def) => {
    // 2.21: a percentage of a size its own content gives would depend on itself
    const t = v221 && auto && def.type === 'percent' ? { ...def, type: 'auto' as const } : def;
    const [s, m] =
      t.type === 'fixed'
        ? [t.value, t.value]
        : t.type === 'percent'
          ? [(size * t.value) / 100, (size * t.value) / 100]
          : [MIN_SIZE, Infinity];
    return { type: t.type, value: t.value, size: s, max: m, start: 0, end: 0 };
  });
  const cellChild = (c: GridCell) => (c.shape ? byId.get(c.shape) : undefined);

  // auto base size (span 1)
  for (const cell of input.cells) {
    const [prop, sp] = column ? [cell.column, cell.columnSpan] : [cell.row, cell.rowSpan];
    if (sp !== 1 || prop > tracks.length || prop < 1) continue;
    const t = tracks[prop - 1]!;
    if (t.type !== 'auto' && t.type !== 'flex') continue;
    const child = cellChild(cell);
    if (!child) continue;
    t.size = Math.max(t.size, minSize(column, child, v221));
  }

  const inRange = (cell: GridCell) => {
    const [a, b] = span(column, cell);
    return a >= 0 && b <= tracks.length && a < b;
  };
  const hasFlex = (cell: GridCell) => {
    const [a, b] = span(column, cell);
    for (let i = a; i < b; i++) if (tracks[i]!.type === 'flex') return true;
    return false;
  };
  const spanOf = (cell: GridCell) => (column ? cell.columnSpan : cell.rowSpan);
  const multi = input.cells.filter((c) => spanOf(c) > 1 && inRange(c));

  // auto multi-span (no flex track in the span)
  for (const cell of multi.filter((c) => !hasFlex(c)).sort((a, b) => spanOf(b) - spanOf(a))) {
    const child = cellChild(cell);
    if (!child) continue;
    let dist = minSize(column, child, v221);
    let autos = 0;
    const [a, b] = span(column, cell);
    for (let i = a; i < b; i++) {
      dist -= tracks[i]!.size;
      if (tracks[i]!.type === 'auto') autos++;
    }
    while (dist > MIN_SIZE && autos > 0) {
      const rest = dist / autos;
      for (let i = a; i < b; i++) {
        const t = tracks[i]!;
        if (t.type !== 'auto') continue;
        let next: number;
        if (t.size + rest < t.max) next = t.size + rest;
        else {
          autos--;
          next = t.max;
        }
        dist -= next - t.size;
        t.size = next;
      }
    }
  }

  // flex multi-span
  for (const cell of multi.filter(hasFlex).sort((a, b) => spanOf(b) - spanOf(a))) {
    const child = cellChild(cell);
    if (!child) continue;
    const [a, b] = span(column, cell);
    let dist = minSize(column, child, v221) - (b - a - 1) * gap;
    let frs = 0;
    for (let i = a; i < b; i++) {
      const t = tracks[i]!;
      if (t.type === 'flex') frs += t.value;
      else dist -= t.size;
    }
    if (dist <= MIN_SIZE) continue;
    const alloc = dist / frs;
    for (let i = a; i < b; i++) {
      const t = tracks[i]!;
      if (t.type === 'flex') t.size = Math.min(Math.max(alloc, t.size), t.max);
    }
  }

  // fr value
  {
    const totGap = gap * (tracks.length - 1);
    let nofr = totGap;
    let frs = 0;
    let curFr = 0;
    for (const t of tracks) {
      if (t.type === 'flex') {
        frs += t.value;
        if (!v221 || t.value > 0) curFr = Math.max(t.size / t.value, curFr);
      } else nofr += t.size;
    }
    const space = Math.max(0, size - nofr);
    const noFr = v221 && !(frs > 0);
    let fr = auto ? curFr : noFr ? 0 : space / frs;
    if (!auto && !noFr) {
      for (let guard = 0; guard < 1000; guard++) {
        let pending = space;
        let free = 0;
        for (const t of tracks) {
          if (t.type !== 'flex') continue;
          const current = t.value * fr;
          if (t.size > current) pending -= t.size;
          else {
            free++;
            pending -= current;
          }
        }
        if (free === 0 || pending >= -0.01) break;
        fr += pending / free;
      }
    }
    for (const t of tracks) {
      if (t.type === 'flex') t.size = Math.min(Math.max(fr * t.value, t.size), t.max);
    }
  }

  // stretch auto tracks
  const stretchOn = column
    ? p.justifyContent === 'stretch' && !auto
    : p.alignContent === 'stretch' && !auto;
  if (tracks.length && stretchOn) {
    const tot = tracks.reduce((s, t) => s + t.size, 0) + gap * (tracks.length - 1);
    const free = size - tot;
    if (free > 0) {
      const autos = tracks.filter((t) => t.type === 'auto').length;
      const add = free / autos;
      for (const t of tracks) if (t.type === 'auto') t.size = Math.min(t.max, t.size + add);
    }
  }

  return tracks;
}

/** Place the tracks: offsets from the board origin along the axis. */
function anchorTracks(column: boolean, input: GridInput, tracks: Track[], box: Box): void {
  const p = input.props;
  const gap = column ? p.columnGap : p.rowGap;
  {
    const len = tracks.reduce((s, t) => s + t.size, 0);
    const full = column ? box.width : box.height;
    const padStart = column ? p.padding.left : p.padding.top;
    const padEnd = column ? p.padding.right : p.padding.bottom;
    const align = column ? p.justifyContent : p.alignContent;
    const totGap = tracks.length ? gap * (tracks.length - 1) : 0;
    const tot = len + totGap;
    const padSize = full - padStart - padEnd;
    let margin: number;
    let realGap: number;
    // 2.21: fewer than two tracks have no space between them to share
    const alone = input.v221 && align === 'space-between' && tracks.length < 2;
    switch (alone ? 'start' : align) {
      case 'end':
        margin = full - padEnd - tot;
        realGap = gap;
        break;
      case 'center':
        margin = (full - tot) / 2;
        realGap = gap;
        break;
      case 'space-around': {
        const eff = (padSize - len) / tracks.length;
        margin = padStart + eff / 2;
        realGap = eff;
        break;
      }
      case 'space-between':
        margin = padStart;
        realGap = Math.max(gap, (padSize - len) / (tracks.length - 1));
        break;
      default:
        margin = padStart;
        realGap = gap;
    }
    let cursor = margin;
    for (const t of tracks) {
      t.start = cursor;
      t.end = cursor + t.size;
      cursor = t.end + realGap;
    }
  }
}

/** The size around the tracks, with their gaps and the paddings. */
function tracksSize(column: boolean, input: GridInput, tracks: Track[]): number {
  const p = input.props;
  return (
    tracks.reduce((s, t) => s + t.size, 0) +
    (column ? p.padding.left + p.padding.right : p.padding.top + p.padding.bottom) +
    Math.max(tracks.length - 1, 0) * (column ? p.columnGap : p.rowGap)
  );
}

/**
 * 2.21 (`grid_content_size`): the size a grid needs to hold its content, as
 * when it hugs it: the least a fill grid takes in the tracks of its parent.
 */
export function gridContentSize(input: GridInput): { width: number; height: number } {
  const byId = new Map(input.children.map((c) => [c.id, c]));
  const box = { ...input.box, width: 0, height: 0 };
  const size = (column: boolean) =>
    tracksSize(column, input, sizeTracks(column, input, byId, box, true));
  return { width: size(true), height: size(false) };
}

function place(
  align: string | undefined,
  items: AlignItems,
  cellSize: number,
  childSize: number,
  mStart: number,
  mEnd: number,
  v221: boolean,
): number {
  const a = align && align !== 'auto' ? align : undefined;
  const v = a ?? items;
  switch (v) {
    case 'center':
      return (cellSize - childSize + (v221 ? mStart - mEnd : 0)) / 2;
    case 'end':
      return cellSize - childSize + (v221 ? -mEnd : mEnd);
    default:
      return mStart;
  }
}

export function solveGrid(input: GridInput): LayoutResult {
  const byId = new Map(input.children.map((c) => [c.id, c]));
  const cols = sizeTracks(true, input, byId);
  const rows = sizeTracks(false, input, byId);
  const { props: p } = input;
  const v221 = !!input.v221;
  let box = input.box;
  let { width: boardW, height: boardH } = box;
  if (input.children.length > 0) {
    if (input.autoW) boardW = tracksSize(true, input, cols);
    if (input.autoH) boardH = tracksSize(false, input, rows);
    if (v221) {
      const own = input.own ?? {};
      const w = input.autoW ? clampOwn(boardW, own.minW, own.maxW) : boardW;
      const h = input.autoH ? clampOwn(boardH, own.minH, own.maxH) : boardH;
      const fixW = Math.abs(w - boardW) > MIN_SIZE;
      const fixH = Math.abs(h - boardH) > MIN_SIZE;
      [boardW, boardH] = [w, h];
      if (fixW || fixH) {
        box = { ...box, width: w, height: h };
        if (fixW) cols.splice(0, cols.length, ...sizeTracks(true, input, byId, box, false));
        if (fixH) rows.splice(0, rows.length, ...sizeTracks(false, input, byId, box, false));
      }
    }
  }
  anchorTracks(true, input, cols, box);
  anchorTracks(false, input, rows, box);
  const out: Placed[] = [];
  for (const cell of input.cells) {
    const child = cell.shape ? byId.get(cell.shape) : undefined;
    if (!child) continue;
    const c0 = cell.column - 1;
    const c1 = cell.column + cell.columnSpan - 2;
    const r0 = cell.row - 1;
    const r1 = cell.row + cell.rowSpan - 2;
    if (c0 < 0 || r0 < 0 || c1 >= cols.length || r1 >= rows.length || c1 < c0 || r1 < r0) continue;
    const cx = cols[c0]!.start;
    const cw = cols[c1]!.end - cx;
    const cy = rows[r0]!.start;
    const ch = rows[r1]!.end - cy;
    const m = child.margin;
    let width = child.box.width;
    if (child.hFill) {
      width = cw - m.left - m.right;
      width = Math.min(Math.max(width, child.minW ?? MIN_SIZE), child.maxW ?? Infinity);
    }
    let height = child.box.height;
    if (child.vFill) {
      height = ch - m.top - m.bottom;
      height = Math.min(Math.max(height, child.minH ?? MIN_SIZE), child.maxH ?? Infinity);
    }
    const vpos = child.vFill
      ? m.top
      : place(cell.alignSelf, p.alignItems, ch, child.box.height, m.top, m.bottom, v221);
    const hpos = child.hFill
      ? m.left
      : place(cell.justifySelf, p.justifyItems, cw, child.box.width, m.left, m.right, v221);
    out.push({ id: child.id, x: box.x + cx + hpos, y: box.y + cy + vpos, width, height });
  }
  return { children: out, width: boardW, height: boardH };
}
