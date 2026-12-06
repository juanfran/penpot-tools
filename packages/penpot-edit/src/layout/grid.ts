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
 */
import type { AlignContent, AlignItems, ContainerProps, Justify } from './props.ts';
import { MIN_SIZE, type Box, type LayoutResult, type Placed } from './flex.ts';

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

export interface GridChild {
  id: string;
  box: Box;
  hFill: boolean;
  vFill: boolean;
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  margin: { top: number; right: number; bottom: number; left: number };
  /** CLJS solver only: see `FlexChild.content`. */
  content?: { kind: 'flex' | 'grid'; width: number; height: number };
}

export interface GridInput {
  box: Box;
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

function minSize(column: boolean, c: GridChild): number {
  if (column && c.hFill) return c.minW ?? MIN_SIZE;
  if (!column && c.vFill) return c.minH ?? MIN_SIZE;
  return column ? c.box.width : c.box.height;
}

function span(column: boolean, cell: GridCell): [number, number] {
  return column
    ? [cell.column - 1, cell.column + cell.columnSpan - 1]
    : [cell.row - 1, cell.row + cell.rowSpan - 1];
}

function justifyToAlign(j: Justify): AlignContent {
  return j;
}

function calculateTracks(column: boolean, input: GridInput, byId: Map<string, GridChild>): Track[] {
  const { box, props: p } = input;
  const size = column
    ? box.width - p.padding.left - p.padding.right
    : box.height - p.padding.top - p.padding.bottom;
  const auto = column ? input.autoW : input.autoH;
  const defs = column ? input.columns : input.rows;
  const gap = column ? p.columnGap : p.rowGap;

  const tracks: Track[] = defs.map((t) => {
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
    t.size = Math.max(t.size, minSize(column, child));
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
    let dist = minSize(column, child);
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
    let dist = minSize(column, child) - (b - a - 1) * gap;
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
        curFr = Math.max(t.size / t.value, curFr);
      } else nofr += t.size;
    }
    const space = Math.max(0, size - nofr);
    let fr = auto ? curFr : space / frs;
    if (!auto) {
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
    ? p.justifyContent === 'stretch' && !input.autoW
    : p.alignContent === 'stretch' && !input.autoH;
  if (tracks.length && stretchOn) {
    const tot = tracks.reduce((s, t) => s + t.size, 0) + gap * (tracks.length - 1);
    const free = size - tot;
    if (free > 0) {
      const autos = tracks.filter((t) => t.type === 'auto').length;
      const add = free / autos;
      for (const t of tracks) if (t.type === 'auto') t.size = Math.min(t.max, t.size + add);
    }
  }

  // anchors (offsets from the board origin along the axis)
  {
    const len = tracks.reduce((s, t) => s + t.size, 0);
    const full = column ? box.width : box.height;
    const padStart = column ? p.padding.left : p.padding.top;
    const padEnd = column ? p.padding.right : p.padding.bottom;
    const align = column ? justifyToAlign(p.justifyContent) : p.alignContent;
    const totGap = tracks.length ? gap * (tracks.length - 1) : 0;
    const tot = len + totGap;
    const padSize = full - padStart - padEnd;
    let margin: number;
    let realGap: number;
    switch (align) {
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
  return tracks;
}

function place(
  align: string | undefined,
  items: AlignItems,
  cellSize: number,
  childSize: number,
  mStart: number,
  mEnd: number,
): number {
  const a = align && align !== 'auto' ? align : undefined;
  const v = a ?? items;
  switch (v) {
    case 'center':
      return (cellSize - childSize) / 2;
    case 'end':
      return mEnd + cellSize - childSize;
    default:
      return mStart;
  }
}

export function solveGrid(input: GridInput): LayoutResult {
  const byId = new Map(input.children.map((c) => [c.id, c]));
  const cols = calculateTracks(true, input, byId);
  const rows = calculateTracks(false, input, byId);
  const { box, props: p } = input;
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
      : place(cell.alignSelf, p.alignItems, ch, child.box.height, m.top, m.bottom);
    const hpos = child.hFill
      ? m.left
      : place(cell.justifySelf, p.justifyItems, cw, child.box.width, m.left, m.right);
    out.push({ id: child.id, x: box.x + cx + hpos, y: box.y + cy + vpos, width, height });
  }
  let width = box.width;
  let height = box.height;
  if ((input.autoW || input.autoH) && input.children.length > 0) {
    if (input.autoW) {
      width =
        cols.reduce((s, t) => s + t.size, 0) +
        p.padding.left +
        p.padding.right +
        Math.max(cols.length - 1, 0) * p.columnGap;
    }
    if (input.autoH) {
      height =
        rows.reduce((s, t) => s + t.size, 0) +
        p.padding.top +
        p.padding.bottom +
        Math.max(rows.length - 1, 0) * p.rowGap;
    }
  }
  return { children: out, width, height };
}
