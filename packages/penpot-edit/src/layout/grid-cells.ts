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

function sortedCells(board: ShapeRecord, cells: Record<string, Rec>): Rec[] {
  const byRow = (board['layoutGridDir'] ?? 'row') === 'row';
  const key = (c: Rec) =>
    byRow ? [Number(c['row']), Number(c['column'])] : [Number(c['column']), Number(c['row'])];
  return Object.values(cells).sort((a, b) => {
    const [a1, a2] = key(a);
    const [b1, b2] = key(b);
    return a1! - b1! || a2! - b2!;
  });
}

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
