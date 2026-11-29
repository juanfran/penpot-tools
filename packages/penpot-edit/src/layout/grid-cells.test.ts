import { describe, expect, it } from 'vitest';
import type { Objects, ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';
import { assignCellPositions, resizeGridTracks } from './grid-cells.ts';

type Rec = Record<string, unknown>;

const fr = { type: 'flex', value: 1 };

/** A row grid `cols` × `rows`, one child per cell in reading order (manual cells, as an import). */
function grid(cols: number, rows: number, kids: string[], position = 'manual') {
  const cells: Record<string, Rec> = {};
  let k = 0;
  for (let r = 1; r <= rows; r++)
    for (let c = 1; c <= cols; c++) {
      const kid = kids[k++];
      const id = `cell-${r}-${c}`;
      cells[id] = {
        id,
        row: r,
        column: c,
        rowSpan: 1,
        columnSpan: 1,
        position: kid ? position : 'auto',
        alignSelf: 'auto',
        justifySelf: 'auto',
        shapes: kid ? [kid] : [],
      };
    }
  const board = {
    id: 'g',
    name: 'Stats',
    type: 'frame',
    layout: 'grid',
    layoutGridDir: 'row',
    layoutGridColumns: Array.from({ length: cols }, () => ({ ...fr })),
    layoutGridRows: Array.from({ length: rows }, () => ({ type: 'fixed', value: 80 })),
    layoutGridCells: cells,
    shapes: [...kids].reverse(),
  } as unknown as ShapeRecord;
  const objects = { g: board } as unknown as Objects;
  for (const kid of kids) objects[kid] = { id: kid, name: kid, parentId: 'g' } as ShapeRecord;
  return { board, objects };
}

let n = 0;
const newId = () => `new-${n++}` as Uuid;

/** `{ child: [row, column] }` and the cell count. */
function layoutOf(cells: Record<string, Rec>) {
  const at: Record<string, [number, number]> = {};
  for (const c of Object.values(cells))
    for (const s of c['shapes'] as string[]) at[s] = [Number(c['row']), Number(c['column'])];
  return { at, cells: Object.keys(cells).length };
}

describe('resizeGridTracks', () => {
  it('4 → 2 columns: the children of the cut cells go to a new row, warned', () => {
    const { board, objects } = grid(4, 1, ['A', 'B', 'C', 'D']);
    const r = resizeGridTracks(board, objects, { columns: [fr, fr] }, newId);
    expect(r.layoutGridColumns).toHaveLength(2);
    expect(r.layoutGridRows).toEqual([
      { type: 'fixed', value: 80 },
      { type: 'fixed', value: 80 },
    ]);
    expect(layoutOf(r.layoutGridCells)).toEqual({
      at: { A: [1, 1], B: [1, 2], C: [2, 1], D: [2, 2] },
      cells: 4,
    });
    expect(r.warnings).toEqual([
      'added 1 row (80px) for the children left without a cell',
      '2 children lost their cell and were auto-placed: "C" row 1, column 3 → row 2, column 1; "D" row 1, column 4 → row 2, column 2',
    ]);
  });

  it('2 → 3 columns: new empty cells, the children keep theirs (as the editor)', () => {
    const { board, objects } = grid(2, 2, ['A', 'B', 'C', 'D']);
    const r = resizeGridTracks(board, objects, { columns: [fr, fr, fr] }, newId);
    expect(layoutOf(r.layoutGridCells)).toEqual({
      at: { A: [1, 1], B: [1, 2], C: [2, 1], D: [2, 2] },
      cells: 6,
    });
    expect(r.warnings).toEqual([]);
    // auto cells: the ones after the new empty cell turn manual (reassign-positions), no reflow
    const auto = grid(2, 2, ['A', 'B', 'C', 'D'], 'auto');
    const a = resizeGridTracks(auto.board, auto.objects, { columns: [fr, fr, fr] }, newId);
    const after = assignCellPositions(
      { ...auto.board, layoutGridCells: a.layoutGridCells } as unknown as ShapeRecord,
      auto.objects,
    );
    expect(layoutOf(after).at).toEqual({ A: [1, 1], B: [1, 2], C: [2, 1], D: [2, 2] });
  });

  it('both axes given: rows added first hold the cut children, no extra track', () => {
    const { board, objects } = grid(4, 1, ['A', 'B', 'C', 'D']);
    const r = resizeGridTracks(board, objects, { columns: [fr, fr], rows: [fr, fr] }, newId);
    expect(r.layoutGridRows).toEqual([fr, fr]);
    expect(layoutOf(r.layoutGridCells).at).toEqual({ A: [1, 1], B: [1, 2], C: [2, 1], D: [2, 2] });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^2 children lost their cell/);
  });

  it('no rows left while the grid has children: one 1fr row is kept, warned (as assign-cells)', () => {
    const { board, objects } = grid(2, 1, ['A', 'B']);
    const r = resizeGridTracks(board, objects, { rows: [] }, newId);
    expect(r.layoutGridRows).toEqual([fr]);
    expect(r.layoutGridColumns).toHaveLength(2);
    expect(layoutOf(r.layoutGridCells)).toEqual({ at: { A: [1, 1], B: [1, 2] }, cells: 2 });
    expect(r.warnings).toEqual([
      'kept 1 row (1fr): a grid with children needs at least one row and one column',
    ]);
  });

  it('no columns left: one 1fr column, the cut children go to new rows', () => {
    const { board, objects } = grid(2, 1, ['A', 'B']);
    const r = resizeGridTracks(board, objects, { columns: [] }, newId);
    expect(r.layoutGridColumns).toEqual([fr]);
    expect(r.layoutGridRows).toHaveLength(2);
    expect(layoutOf(r.layoutGridCells)).toEqual({ at: { A: [1, 1], B: [2, 1] }, cells: 2 });
    expect(r.warnings[0]).toBe(
      'kept 1 column (1fr): a grid with children needs at least one row and one column',
    );
    expect(r.warnings.slice(1)).toEqual([
      'added 1 row (80px) for the children left without a cell',
      '1 child lost its cell and was auto-placed: "B" row 1, column 2 → row 2, column 1',
    ]);
  });

  it('an empty grid may lose every track; absolute and hidden children need no cell', () => {
    const empty = grid(2, 1, []);
    const r = resizeGridTracks(empty.board, empty.objects, { rows: [] }, newId);
    expect(r.layoutGridRows).toEqual([]);
    expect(r.layoutGridCells).toEqual({});
    expect(r.warnings).toEqual([]);
    const { board, objects } = grid(2, 1, ['A', 'B']);
    objects['A' as Uuid]!['layoutItemAbsolute'] = true;
    objects['B' as Uuid]!['hidden'] = true;
    expect(resizeGridTracks(board, objects, { rows: [] }, newId).layoutGridRows).toEqual([]);
  });

  it('a child no longer in the board is not re-placed', () => {
    const { board, objects } = grid(4, 1, ['A', 'B', 'C', 'D']);
    // the caller already took D out (deleted or moved by the same edit)
    const r = resizeGridTracks(
      { ...board, shapes: ['C', 'B', 'A'] } as unknown as ShapeRecord,
      objects,
      { columns: [fr, fr, fr] },
      newId,
    );
    expect(r.layoutGridRows).toHaveLength(1);
    expect(layoutOf(r.layoutGridCells)).toEqual({
      at: { A: [1, 1], B: [1, 2], C: [1, 3] },
      cells: 3,
    });
    expect(r.warnings).toEqual([]);
  });

  it('column grid: the cut children go to new columns (the axis left alone)', () => {
    const { board, objects } = grid(1, 4, ['A', 'B', 'C', 'D']);
    board['layoutGridDir'] = 'column';
    const r = resizeGridTracks(
      board,
      objects,
      {
        rows: [
          { type: 'fixed', value: 80 },
          { type: 'fixed', value: 80 },
        ],
      },
      newId,
    );
    expect(r.layoutGridColumns).toHaveLength(2);
    expect(layoutOf(r.layoutGridCells).at).toEqual({
      A: [1, 1],
      B: [2, 1],
      C: [1, 2],
      D: [2, 2],
    });
    expect(r.warnings[0]).toBe('added 1 column (1fr) for the children left without a cell');
  });

  it('a removed track shortens the spans crossing it', () => {
    const { board, objects } = grid(3, 1, ['A']);
    const cells = board['layoutGridCells'] as Record<string, Rec>;
    cells['cell-1-1']!['columnSpan'] = 3;
    delete cells['cell-1-2'];
    delete cells['cell-1-3'];
    const r = resizeGridTracks(board, objects, { columns: [fr] }, newId);
    expect(Object.values(r.layoutGridCells)).toMatchObject([{ column: 1, columnSpan: 1 }]);
    expect(r.warnings).toEqual([]);
  });
});
