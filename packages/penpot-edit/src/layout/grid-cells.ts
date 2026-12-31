/**
 * Grid cell bookkeeping the editor does whenever `update-shapes` touches a
 * grid board without a pure translation (`generate-update-shapes` in
 * `common/logic/shapes.cljc`): `assign-cell-positions` (drop children that
 * left the grid or became absolute / hidden from their cells, promote cells
 * after a manual one to `manual`, compact shapes of auto cells into the
 * first auto cells) and `reorder-grid-children` (`shapes` in reverse cell
 * order, hidden and absolute children keep their slots). Spec:
 * `common/types/shape/layout.cljc` (read, re-implemented). Copies are left
 * alone: component sync owns their order.
 */
import type { Objects, ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';

type Rec = Record<string, unknown>;

/** The cells of `board` in its flow order (by row, or by column). */
export function sortedCells<C extends Rec>(board: ShapeRecord, cells: Record<string, C>): C[] {
  const byRow = (board['layoutGridDir'] ?? 'row') === 'row';
  const key = (c: Rec) =>
    byRow ? [Number(c['row']), Number(c['column'])] : [Number(c['column']), Number(c['row'])];
  return Object.values(cells).sort((a, b) => {
    const [a1, a2] = key(a);
    const [b1, b2] = key(b);
    return a1! - b1! || a2! - b2!;
  });
}

/** Point the cells of `shape` (a copied grid board) at the copies of their layers. */
export function remapGridCells(shape: ShapeRecord, ids: Map<Uuid, Uuid>): void {
  const cells = shape['layoutGridCells'] as Record<string, Rec> | undefined;
  if (!cells || typeof cells !== 'object') return;
  const out: Record<string, Rec> = {};
  for (const [k, cell] of Object.entries(cells)) {
    const shapes = (cell['shapes'] as Uuid[] | undefined) ?? [];
    out[k] = { ...cell, shapes: shapes.map((s) => ids.get(s) ?? s) };
  }
  shape['layoutGridCells'] = out;
}

/** A new empty `auto` cell, as Penpot adds one with a track. */
export const autoCell = (id: string, row: number, column: number) => ({
  id,
  row,
  rowSpan: 1,
  column,
  columnSpan: 1,
  position: 'auto',
  alignSelf: 'auto',
  justifySelf: 'auto',
  shapes: [] as string[],
});

const absent = (objects: Objects, id: Uuid) => {
  const s = objects[id];
  return !s || s['layoutItemAbsolute'] === true || s['hidden'] === true;
};

/** `assign-cell-positions`: the new `layoutGridCells`. */
export function assignCellPositions(board: ShapeRecord, objects: Objects): Record<string, Rec> {
  const children = new Set((board['shapes'] as Uuid[] | undefined) ?? []);
  const cells: Record<string, Rec> = {};
  for (const [k, c] of Object.entries((board['layoutGridCells'] as Record<string, Rec>) ?? {})) {
    cells[k] = {
      ...c,
      shapes: ((c['shapes'] as Uuid[] | undefined) ?? []).filter(
        (id) => children.has(id) && !absent(objects, id),
      ),
    };
  }
  // reassign-positions
  let auto = true;
  for (const cell of sortedCells(board, cells)) {
    const empty = !(cell['shapes'] as Uuid[]).length;
    const single = Number(cell['rowSpan'] ?? 1) === 1 && Number(cell['columnSpan'] ?? 1) === 1;
    const pos = cell['position'];
    if (empty && pos === 'manual' && single) auto = false;
    else if (!single && pos === 'auto') {
      cell['position'] = 'manual';
      auto = false;
    } else if (empty) auto = false;
    else if (!auto && pos === 'auto') cell['position'] = 'manual';
    else if (pos === 'manual') auto = false;
    cells[String(cell['id'])] = cell;
  }
  // position-auto-shapes
  const autoCells = sortedCells(board, cells).filter(
    (c) =>
      c['position'] === 'auto' &&
      Number(c['rowSpan'] ?? 1) === 1 &&
      Number(c['columnSpan'] ?? 1) === 1,
  );
  const shapes = autoCells.flatMap((c) => c['shapes'] as Uuid[]);
  autoCells.forEach((c, i) => {
    cells[String(c['id'])] = { ...c, shapes: shapes[i] ? [shapes[i]] : [] };
  });
  return cells;
}

/**
 * Cells for a board that becomes a grid, `kids` in them: each in the cell it
 * names while that one is free, else in the next free one along the flow
 * (`assign-cells`). 1fr tracks are added while they do not fit: rows when
 * only columns are given (and the other way round), else across the flow.
 */
export function newGridCells(
  board: ShapeRecord,
  objects: Objects,
  tracks: { columns?: readonly Rec[]; rows?: readonly Rec[] },
  kids: ReadonlyArray<{ id: Uuid; row?: number; column?: number }>,
  newId: () => Uuid,
): Omit<GridTracksResult, 'warnings'> {
  const fr = { type: 'flex', value: 1 };
  const columns = tracks.columns?.length ? [...tracks.columns] : [fr];
  const rows = tracks.rows?.length ? [...tracks.rows] : [fr];
  const addRows = tracks.rows?.length
    ? !!tracks.columns?.length && (board['layoutGridDir'] ?? 'row') === 'row'
    : true;
  while (columns.length * rows.length < kids.length) (addRows ? rows : columns).push(fr);
  const cells: Record<string, ReturnType<typeof autoCell>> = {};
  for (let row = 1; row <= rows.length; row++)
    for (let column = 1; column <= columns.length; column++) {
      const id = newId();
      cells[id] = autoCell(id, row, column);
    }
  const flow = sortedCells(board, cells);
  const homeless = kids.filter((k) => {
    const c = flow.find((x) => x.row === k.row && x.column === k.column && !x.shapes.length);
    c?.shapes.push(k.id);
    return !c;
  });
  for (const k of homeless) flow.find((c) => !c.shapes.length)?.shapes.push(k.id);
  return {
    layoutGridColumns: columns,
    layoutGridRows: rows,
    layoutGridCells: assignCellPositions(
      { ...board, layoutGridCells: cells } as unknown as ShapeRecord,
      objects,
    ),
  };
}

type Axis = 'columns' | 'rows';

const AXIS = {
  columns: { attr: 'layoutGridColumns', prop: 'column', span: 'columnSpan', other: 'rows' },
  rows: { attr: 'layoutGridRows', prop: 'row', span: 'rowSpan', other: 'columns' },
} as const;

export interface GridTracksResult {
  layoutGridColumns: Rec[];
  layoutGridRows: Rec[];
  layoutGridCells: Record<string, Rec>;
  /** What changed beyond the tracks asked for: added tracks, re-placed children. */
  warnings: string[];
}

/**
 * New track lists for a grid board, Penpot's track edits applied to its
 * cells (`add-grid-track` / `remove-grid-column|row` + `assign-cells`,
 * read in `common/types/shape/layout.cljc`): tracks are added and removed at
 * the end; an added track gets one auto cell per slot of the other axis; a
 * removed track drops its single-track cells and shortens the spans that
 * cross it; the children of dropped cells then go, in their old reading
 * order, to the free cells (sorted by the grid direction), with tracks added
 * for them when there are too few. Unlike the editor (which adds them along
 * its direction, columns for a row grid, undoing a column cut) the tracks
 * are added on the axis the caller left alone (rows when only columns
 * changed; with both, rows for a row grid, as CSS auto-flow). An axis left
 * with no track while the board has in-flow children keeps one 1fr track
 * (as `assign-cells`). Only children in the board's `shapes` are re-placed:
 * pass the board without the ones the same edit deletes or moves out. Each
 * such addition and re-placed child is warned.
 */
export function resizeGridTracks(
  board: ShapeRecord,
  objects: Objects,
  next: { columns?: readonly Rec[]; rows?: readonly Rec[] },
  newId: () => Uuid,
): GridTracksResult {
  const want: Record<Axis, Rec[]> = {
    columns: [...((next.columns ?? board['layoutGridColumns'] ?? []) as Rec[])],
    rows: [...((next.rows ?? board['layoutGridRows'] ?? []) as Rec[])],
  };
  const count: Record<Axis, number> = {
    columns: ((board['layoutGridColumns'] as Rec[] | undefined) ?? []).length,
    rows: ((board['layoutGridRows'] as Rec[] | undefined) ?? []).length,
  };
  const before = { ...count };
  const warnings: string[] = [];
  const children = new Set((board['shapes'] as Uuid[] | undefined) ?? []);
  // A grid with children keeps at least one track per axis: assign-cells
  // adds a default (1fr) one to an emptied axis before placing them.
  if ([...children].some((id) => !absent(objects, id))) {
    for (const axis of ['rows', 'columns'] as const) {
      if (want[axis].length) continue;
      want[axis].push({ type: 'flex', value: 1 });
      warnings.push(
        `kept 1 ${axis === 'rows' ? 'row' : 'column'} (1fr): a grid with children needs at least one row and one column`,
      );
    }
  }
  const cells: Record<string, Rec> = {};
  for (const [k, c] of Object.entries((board['layoutGridCells'] as Record<string, Rec>) ?? {}))
    cells[k] = { ...c, shapes: [...((c['shapes'] as Uuid[] | undefined) ?? [])] };
  const num = (c: Rec, k: string) => Number(c[k] ?? 1);
  const addTrack = (axis: Axis) => {
    const { prop, span, other } = AXIS[axis];
    const o = AXIS[other];
    const track = ++count[axis];
    const covered = new Set<number>();
    for (const c of Object.values(cells)) {
      if (num(c, prop) <= track && track < num(c, prop) + num(c, span))
        for (let k = num(c, o.prop); k < num(c, o.prop) + num(c, o.span); k++) covered.add(k);
    }
    for (let k = 1; k <= count[other]; k++) {
      if (covered.has(k)) continue;
      const id = newId();
      cells[id] = prop === 'row' ? autoCell(id, track, k) : autoCell(id, k, track);
    }
  };
  /** Children of the dropped cells, with the place they had. */
  const orphans: Array<{ id: Uuid; row: number; column: number }> = [];
  const removeTrack = (axis: Axis) => {
    const { prop, span } = AXIS[axis];
    const track = count[axis]--;
    for (const [k, c] of Object.entries(cells)) {
      const at = num(c, prop);
      if (at === track && num(c, span) === 1) {
        for (const id of c['shapes'] as Uuid[])
          orphans.push({ id, row: num(c, 'row'), column: num(c, 'column') });
        delete cells[k];
      } else if (at <= track && track < at + num(c, span)) c[span] = num(c, span) - 1;
    }
  };
  for (const axis of ['columns', 'rows'] as const)
    while (count[axis] < want[axis].length) addTrack(axis);
  for (const axis of ['columns', 'rows'] as const)
    while (count[axis] > want[axis].length) removeTrack(axis);

  const byRow = (board['layoutGridDir'] ?? 'row') === 'row';
  const name = (id: Uuid) => `"${String(objects[id]?.name ?? id)}"`;
  // compact the auto cells as the editor does, then place the orphans
  // (only the board's own in-flow children: one the caller deletes or moves
  // out in the same edit is not in its `shapes` and needs no cell)
  let laid = { ...board, layoutGridCells: cells } as unknown as ShapeRecord;
  let placed = assignCellPositions(laid, objects);
  const homeless = orphans
    .filter((o) => children.has(o.id) && !absent(objects, o.id))
    .sort((a, b) =>
      byRow ? a.row - b.row || a.column - b.column : a.column - b.column || a.row - b.row,
    );
  if (homeless.length) {
    const free = () =>
      sortedCells(laid, placed).filter((c) => !(c['shapes'] as Uuid[]).length).length;
    const changedCols = before.columns !== want.columns.length;
    const changedRows = before.rows !== want.rows.length;
    const grow: Axis =
      changedCols && !changedRows
        ? 'rows'
        : changedRows && !changedCols
          ? 'columns'
          : byRow
            ? 'rows'
            : 'columns';
    const per = Math.max(1, count[AXIS[grow].other]);
    const extra = Math.max(0, Math.ceil((homeless.length - free()) / per));
    if (extra) {
      const tracks = want[grow];
      const value = structuredClone(tracks[tracks.length - 1] ?? { type: 'flex', value: 1 });
      for (let i = 0; i < extra; i++) {
        tracks.push(structuredClone(value));
        Object.assign(cells, placed);
        addTrack(grow);
      }
      laid = { ...board, layoutGridCells: cells } as unknown as ShapeRecord;
      placed = assignCellPositions(laid, objects);
      warnings.push(
        `added ${extra} ${grow === 'rows' ? 'row' : 'column'}${extra > 1 ? 's' : ''} (${trackCss(value)}) for the children left without a cell`,
      );
    }
    const freeCells = sortedCells(laid, placed).filter((c) => !(c['shapes'] as Uuid[]).length);
    const moves: string[] = [];
    homeless.forEach((o, i) => {
      const c = freeCells[i];
      if (!c) return;
      placed[String(c['id'])] = { ...c, shapes: [o.id], position: 'auto' };
      moves.push(
        `${name(o.id)} row ${o.row}, column ${o.column} → row ${num(c, 'row')}, column ${num(c, 'column')}`,
      );
    });
    if (moves.length)
      warnings.push(
        `${moves.length} child${moves.length > 1 ? 'ren' : ''} lost ${moves.length > 1 ? 'their' : 'its'} cell and ${moves.length > 1 ? 'were' : 'was'} auto-placed: ${moves.join('; ')}`,
      );
  }
  return {
    layoutGridColumns: want.columns,
    layoutGridRows: want.rows,
    layoutGridCells: placed,
    warnings,
  };
}

function trackCss(t: Rec): string {
  const v = t['value'];
  switch (t['type']) {
    case 'fixed':
      return `${String(v)}px`;
    case 'percent':
      return `${String(v)}%`;
    case 'flex':
      return `${String(v ?? 1)}fr`;
    default:
      return 'auto';
  }
}

/** `reorder-grid-children`: the new `shapes` order for `board` with `cells`. */
export function reorderGridChildren(board: ShapeRecord, cells: Record<string, Rec>): Uuid[] {
  const shapes = (board['shapes'] as Uuid[] | undefined) ?? [];
  const child = new Set(shapes);
  const inCell: Uuid[] = [];
  for (const c of sortedCells(board, cells)) {
    const first = ((c['shapes'] as Uuid[] | undefined) ?? [])[0];
    if (first && child.has(first) && !inCell.includes(first)) inCell.push(first);
  }
  const slot = new Set(inCell);
  const ordered = [...inCell].reverse();
  let i = 0;
  return shapes.map((id) => (slot.has(id) ? ordered[i++]! : id));
}
