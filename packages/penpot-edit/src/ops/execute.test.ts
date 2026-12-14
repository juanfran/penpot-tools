/**
 * planEdit / planPages through the real write path (`executeWrite` +
 * `executeUndo`) against the in-memory fake backend; plus grid layouts.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { planPages } from '../pages/pages.ts';
import { planEdit } from './plan.ts';
import {
  circle,
  frame,
  groupOf,
  makeFile,
  normalize,
  obj,
  rect,
  roundTrip,
  seed,
  text,
} from './test-helpers.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function setup() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 300, height: 300 });
  const a = rect({
    name: 'A',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 10,
    width: 20,
    height: 20,
  });
  const b = rect({
    name: 'B',
    parentId: board.id,
    frameId: board.id,
    x: 50,
    y: 10,
    width: 20,
    height: 20,
  });
  const t = text({
    name: 'T',
    text: 'Hi',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 50,
    width: 50,
    height: 20,
  });
  const gx = rect({
    name: 'gx',
    parentId: board.id,
    frameId: board.id,
    x: 100,
    y: 100,
    width: 20,
    height: 20,
  });
  const g = groupOf([gx], { name: 'G', parentId: board.id, frameId: board.id });
  gx.parentId = g.id;
  seed(f, p, [board, a, b, t, g, gx]);
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-ops-'));
  dirs.push(dir);
  const journal = new Journal({ dir: join(dir, 'journal') });
  const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'locks') } };
  return { f, p, board, a, b, t, g, gx, client, common };
}

describe('through executeWrite / executeUndo', () => {
  it('a batch of every op is written, then undone back to the original', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [
        { op: 'move', ids: s.a.id, dx: 5, dy: 5 },
        { op: 'resize', ids: s.b.id, width: 40 },
        { op: 'rotate', ids: s.b.id, by: 15 },
        { op: 'duplicate', ids: s.a.id, dx: 0, dy: 40 },
        { op: 'rename', ids: '$3', name: '{name} copy' },
        { op: 'set', ids: s.t.id, props: { text: 'Hello there', opacity: 0.5 } },
        { op: 'group', ids: [s.a.id, '$3'], name: 'Pair' },
        { op: 'wrap-in-board', ids: s.b.id, name: 'Wrap', layout: 'flex' },
        { op: 'reorder', ids: '$6', to: 'back' },
        { op: 'reparent', ids: s.gx.id, parent: 'root' },
        { op: 'lock', ids: '$7' },
        { op: 'hide', ids: s.t.id },
        { op: 'ungroup', ids: '$6' },
        { op: 'delete', ids: '$3' },
      ],
    });
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    const server = s.client.server(s.f.id);
    expect(obj(server, s.p, s.g.id)).toBeUndefined(); // emptied by the reparent
    expect(obj(server, s.p, s.gx.id).parentId).toBe('00000000-0000-0000-0000-000000000000');
    expect(obj(server, s.p, s.t.id)).toMatchObject({ hidden: true, opacity: 0.5 });
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.status).toBe('written');
    expect(normalize({ ...s.client.server(s.f.id), revn: 0 })).toEqual(
      normalize({ ...s.f, revn: 0 }),
    );
  });

  it('a precondition failure refuses a tree edit as a whole (atomic)', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [
        { op: 'group', ids: [s.a.id, s.b.id] },
        { op: 'set', ids: s.t.id, props: { opacity: 0.2 } },
      ],
    });
    // someone moves A meanwhile
    s.client.externalEdit(s.f.id, [
      {
        type: 'mov-objects',
        pageId: s.p,
        parentId: '00000000-0000-0000-0000-000000000000',
        shapes: [s.a.id],
      } as never,
    ]);
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('refused');
    expect(res.warnings?.join('\n')).toMatch(/plan is atomic/);
  });

  it('pages too', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planPages(file, [
      { op: 'duplicate', pageId: s.p, name: 'Copy' },
      { op: 'create', name: 'Empty', index: 0 },
    ]);
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    expect(s.client.server(s.f.id).data.pages).toHaveLength(3);
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.status).toBe('written');
    expect(s.client.server(s.f.id).data.pages).toEqual([s.p]);
  });
});

describe('grid layouts', () => {
  it('reparent into a grid takes the first free auto cell; delete frees it', () => {
    const s = setup();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    const grid = frame({
      name: 'Grid',
      x: 400,
      y: 0,
      width: 200,
      height: 100,
      layout: 'grid',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: {
        c1: {
          id: '11111111-1111-4111-8111-111111111111',
          row: 1,
          rowSpan: 1,
          column: 1,
          columnSpan: 1,
          position: 'auto',
          shapes: [],
        },
        c2: {
          id: '22222222-2222-4222-8222-222222222222',
          row: 1,
          rowSpan: 1,
          column: 2,
          columnSpan: 1,
          position: 'auto',
          shapes: [],
        },
      },
    });
    // cells are keyed by their id
    const cells = grid['layoutGridCells' as never] as Record<string, Record<string, unknown>>;
    (grid as any).layoutGridCells = Object.fromEntries(
      Object.values(cells).map((c) => [c['id'], c]),
    );
    seed(s.f, s.p, [grid]);
    void objs;
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: [s.a.id, s.b.id], parent: grid.id }],
    });
    const post = roundTrip(s.f, plan);
    const got = Object.values(obj(post, s.p, grid.id).layoutGridCells as Record<string, any>).map(
      (c) => c.shapes,
    );
    expect(got).toEqual([[s.a.id], [s.b.id]]);
    const del = planEdit(post, { pageId: s.p, ops: [{ op: 'delete', ids: s.a.id }] });
    const after = roundTrip(post, del);
    expect(
      Object.values(obj(after, s.p, grid.id).layoutGridCells as Record<string, any>).map(
        (c) => c.shapes,
      ),
    ).toEqual([[], [s.b.id]]);
    const mv = planEdit(post, { pageId: s.p, ops: [{ op: 'move', ids: s.a.id, dx: 10 }] });
    expect(mv.changes).toEqual([]);
    expect(mv.warnings.join('\n')).toMatch(/position comes from its cell/);

    // cell: reorder a child to another cell; reparent into a full grid adds a row
    const to2 = roundTrip(
      after,
      planEdit(after, {
        pageId: s.p,
        ops: [{ op: 'reorder', ids: s.b.id, cell: { row: 1, column: 1 } }],
      }),
    );
    const cells2 = Object.values(obj(to2, s.p, grid.id).layoutGridCells as Record<string, any>);
    expect(cells2.find((c) => c.shapes.includes(s.b.id))).toMatchObject({
      row: 1,
      column: 1,
      position: 'manual',
    });
    const extra = rect({ name: 'X', x: 0, y: 200, width: 10, height: 10 });
    seed(to2, s.p, [extra]);
    const full = roundTrip(
      to2,
      planEdit(to2, {
        pageId: s.p,
        ops: [
          { op: 'reparent', ids: [s.t.id], parent: grid.id, cell: { row: 1, column: 2 } },
          { op: 'reparent', ids: [extra.id], parent: grid.id },
        ],
      }),
    );
    const cells3 = Object.values(obj(full, s.p, grid.id).layoutGridCells as Record<string, any>);
    expect(cells3.find((c) => c.shapes.includes(s.t.id))).toMatchObject({ row: 1, column: 2 });
    expect(cells3.find((c) => c.shapes.includes(extra.id))).toMatchObject({ row: 2, column: 1 });
    expect(obj(full, s.p, grid.id).layoutGridRows).toHaveLength(2);
    expect(() =>
      planEdit(full, {
        pageId: s.p,
        ops: [{ op: 'reorder', ids: s.t.id, cell: { x: 1 } as never }],
      }),
    ).toThrow(/cell: \{row, column/);
    // strict: nothing coerced
    for (const cell of [
      { row: 0, column: 1 },
      { row: -1 },
      { row: Number.NaN },
      { row: 1.5 },
      { row: 1, column: 1, rowSpan: 0 },
      { row: '2' },
      { area: '' },
    ])
      expect(
        () =>
          planEdit(full, {
            pageId: s.p,
            ops: [{ op: 'reorder', ids: s.t.id, cell: cell as never }],
          }),
        JSON.stringify(cell),
      ).toThrow(/integer ≥ 1|area name/);
    // a far row: refused at once (a safety bound), not grown row by row
    const t0 = Date.now();
    expect(() =>
      planEdit(full, {
        pageId: s.p,
        ops: [{ op: 'reorder', ids: s.t.id, cell: { row: 1e9, column: 1 } }],
      }),
    ).toThrow(
      /cell row 1000000000 is past row 1000, the most a grid of 2 columns can have \(at most 1000 rows and 20000 cells: a safety bound\)/,
    );
    expect(Date.now() - t0).toBeLessThan(1000);
    // any row within the bound, however far past the last (row 104 of 2)
    const far = roundTrip(
      full,
      planEdit(full, {
        pageId: s.p,
        ops: [{ op: 'reorder', ids: s.t.id, cell: { row: 104, column: 1 } }],
      }),
    );
    expect(obj(far, s.p, grid.id).layoutGridRows).toHaveLength(104);

    // reparent with a cell into the grid the layer is already in: moved
    // there as reorder does, its z-order and constraints untouched
    const before = obj(far, s.p, grid.id);
    const same = planEdit(far, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: [s.t.id], parent: grid.id, cell: { row: 3, column: 2 } }],
    });
    expect(same.changes.map((c) => c.type)).not.toContain('mov-objects');
    expect(same.changes.filter((c) => c.type === 'mod-obj' && (c as any).id !== grid.id)).toEqual(
      [],
    );
    const moved = roundTrip(far, same);
    const cells4 = Object.values(obj(moved, s.p, grid.id).layoutGridCells as Record<string, any>);
    expect(cells4.find((c) => c.shapes.includes(s.t.id))).toMatchObject({ row: 3, column: 2 });
    expect(cells4.filter((c) => c.shapes.includes(s.t.id))).toHaveLength(1);
    expect(obj(moved, s.p, grid.id).shapes).toEqual(before.shapes);
  });
});

describe('grid cell: what cannot be honoured lands in the nearest free cell, with a warning', () => {
  /** A rows × cols grid board with every cell, `areas` naming some by `row,col`. */
  function gridBoard(rows: number, cols: number, areas: Record<string, string> = {}) {
    const cells: Record<string, Record<string, unknown>> = {};
    let n = 0;
    for (let r = 1; r <= rows; r++)
      for (let c = 1; c <= cols; c++) {
        const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
        cells[id] = {
          id,
          row: r,
          rowSpan: 1,
          column: c,
          columnSpan: 1,
          position: 'auto',
          alignSelf: 'auto',
          justifySelf: 'auto',
          shapes: [],
          ...(areas[`${r},${c}`] ? { areaName: areas[`${r},${c}`] } : {}),
        };
      }
    return frame({
      name: 'Grid',
      x: 400,
      y: 0,
      width: 200,
      height: 100,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: Array.from({ length: rows }, () => ({ type: 'flex', value: 1 })),
      layoutGridColumns: Array.from({ length: cols }, () => ({ type: 'flex', value: 1 })),
      layoutGridCells: cells,
    });
  }

  it('a row or a column alone, a full row, an unknown area, a cell outside a grid', () => {
    const s = setup();
    const grid = gridBoard(2, 2, { '1,1': 'hero' });
    const flex = frame({ name: 'Wrap', x: 700, y: 0, width: 200, height: 100, layout: 'flex' });
    const more = ['X', 'Y', 'Z', 'W'].map((name, i) =>
      rect({ name, x: 10 * i, y: 400, width: 10, height: 10 }),
    );
    seed(s.f, s.p, [grid, flex, ...more]);
    const [x, y, z, w] = more.map((m) => m.id);
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'reparent', ids: [s.a.id], parent: grid.id, cell: { row: 2 } },
        { op: 'reparent', ids: [s.b.id], parent: grid.id, cell: { column: 1 } },
        // column 1 is full: a new row
        { op: 'reparent', ids: [s.t.id], parent: grid.id, cell: { column: 1 } },
        { op: 'reparent', ids: [x!], parent: grid.id, cell: { row: 2 } },
        // row 2 is full: the next free cell
        { op: 'reparent', ids: [y!], parent: grid.id, cell: { row: 2 } },
        { op: 'reparent', ids: [z!], parent: grid.id, cell: { area: 'nope' } },
        // not a grid: moved, the cell ignored
        { op: 'reparent', ids: [w!], parent: flex.id, cell: { row: 1, column: 1 } },
        { op: 'reorder', ids: w!, cell: { row: 1, column: 1 } },
      ] as never,
    });
    const post = roundTrip(s.f, plan);
    const cells = Object.values(obj(post, s.p, grid.id).layoutGridCells as Record<string, any>);
    const at = (id: string) => {
      const c = cells.find((c) => c.shapes.includes(id));
      return c && [c.row, c.column];
    };
    expect(at(s.a.id)).toEqual([2, 1]);
    expect(at(s.b.id)).toEqual([1, 1]);
    expect(at(s.t.id)).toEqual([3, 1]);
    expect(at(x!)).toEqual([2, 2]);
    expect(at(y!)).toEqual([1, 2]);
    expect(at(z!)).toEqual([3, 2]);
    expect(obj(post, s.p, grid.id).layoutGridRows).toHaveLength(3);
    expect(obj(post, s.p, w!).parentId).toBe(flex.id);
    const warned = plan.warnings.join('\n');
    expect(warned).toMatch(
      /"A".*: cell has row 2 and no column; placed in its first free column \(row 2, column 1\)/,
    );
    expect(warned).toMatch(
      /"B".*: cell has column 1 and no row; placed in its first free row \(row 1, column 1\)/,
    );
    expect(warned).toMatch(
      /"T".*: cell has column 1 and no row; placed in its first free row \(row 3, column 1\)/,
    );
    expect(warned).toMatch(
      /"Y".*: cell has row 2 and no column, and row 2 is full; placed in the next free cell \(row 1, column 2\)/,
    );
    expect(warned).toMatch(
      /"Z".*: no grid area "nope" \(its areas: hero\); placed in the next free cell \(row 3, column 2\)/,
    );
    expect(warned).toMatch(/cell: "Wrap".* is not a grid board; the cell is ignored/);
    expect(plan.warnings.filter((m) => /is not a grid board/.test(m))).toHaveLength(2);
  });

  it('cell moves of one edit apply together: a swap is two reorders, a vacated cell is free', () => {
    const s = setup();
    const grid = gridBoard(1, 3);
    seed(s.f, s.p, [grid]);
    const placed = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          { op: 'reparent', ids: [s.a.id], parent: grid.id, cell: { row: 1, column: 1 } },
          { op: 'reparent', ids: [s.b.id], parent: grid.id, cell: { row: 1, column: 2 } },
        ],
      }),
    );
    const plan = planEdit(placed, {
      pageId: s.p,
      ops: [
        // A to B's cell, B to A's: neither is "taken"
        { op: 'reorder', ids: s.a.id, cell: { row: 1, column: 2 } },
        { op: 'reorder', ids: s.b.id, cell: { row: 1, column: 1, columnSpan: 1 } },
      ],
    });
    expect(plan.warnings.filter((w) => /cell|row|column/.test(w))).toEqual([]);
    const post = roundTrip(placed, plan);
    const cells = Object.values(obj(post, s.p, grid.id).layoutGridCells as Record<string, any>);
    const at = (id: string) => {
      const c = cells.find((c) => c.shapes.includes(id));
      return c && [c.row, c.column];
    };
    expect(at(s.a.id)).toEqual([1, 2]);
    expect(at(s.b.id)).toEqual([1, 1]);
    expect(obj(post, s.p, grid.id).layoutGridRows).toHaveLength(1);
    // a layer no later op moves still holds its cell: warned, the next free one
    const taken = planEdit(post, {
      pageId: s.p,
      ops: [{ op: 'reorder', ids: s.a.id, cell: { row: 1, column: 1 } }],
    });
    expect(taken.warnings.join('\n')).toMatch(/cell row 1 \/ column 1 is taken/);
  });

  it('a span asked on a taken spot keeps its span in the next free cells; one that fits nowhere says it was dropped', () => {
    const s = setup();
    const grid = gridBoard(3, 3);
    const more = ['X', 'Y'].map((name, i) =>
      rect({ name, x: 10 * i, y: 400, width: 10, height: 10 }),
    );
    seed(s.f, s.p, [grid, ...more]);
    const [x, y] = more.map((m) => m.id);
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'reparent', ids: [s.a.id], parent: grid.id, cell: { row: 1, column: 1 } },
        {
          op: 'reparent',
          ids: [x!],
          parent: grid.id,
          cell: { row: 1, column: 1, rowSpan: 2, columnSpan: 2 },
        },
        { op: 'reparent', ids: [y!], parent: grid.id, cell: { row: 3, column: 1, columnSpan: 4 } },
      ] as never,
    });
    const post = roundTrip(s.f, plan);
    const cells = Object.values(obj(post, s.p, grid.id).layoutGridCells as Record<string, any>);
    const of = (id: string) => cells.find((c) => c.shapes.includes(id));
    expect(of(x!)).toMatchObject({ row: 1, column: 2, rowSpan: 2, columnSpan: 2 });
    expect(of(y!)).toMatchObject({ rowSpan: 1, columnSpan: 1 });
    const warned = plan.warnings.join('\n');
    expect(warned).toMatch(
      /"X".*: cell row 1 \/ column 1 is taken or crosses another cell; placed with its 2 × 2 span in the next free cells \(row 1, column 2\)/,
    );
    expect(warned).toMatch(
      /"Y".*: column 4 is past the grid's 3 column\(s\); no free 1 × 4 cells: placed in the next free cell \(row \d+, column \d+\), its span dropped/,
    );
  });

  it('a huge span alone is refused at once, past the safety bound', () => {
    const s = setup();
    const grid = gridBoard(2, 2);
    seed(s.f, s.p, [grid]);
    for (const cell of [{ rowSpan: 1e8 }, { rowSpan: 1e12 }, { row: 2, rowSpan: 1e12 }]) {
      const t0 = Date.now();
      expect(
        () =>
          planEdit(s.f, {
            pageId: s.p,
            ops: [{ op: 'reparent', ids: [s.a.id], parent: grid.id, cell } as never],
          }),
        JSON.stringify(cell),
      ).toThrow(/is past row 1000, the most a grid of 2 columns can have/);
      expect(Date.now() - t0).toBeLessThan(500);
    }
  });

  it('the shape of the argument is still checked', () => {
    const s = setup();
    const grid = gridBoard(1, 2);
    seed(s.f, s.p, [grid]);
    const plan = (op: Record<string, unknown>) => () =>
      planEdit(s.f, { pageId: s.p, ops: [op as never] });
    expect(plan({ op: 'reparent', ids: [s.a.id], parent: grid.id, cell: {} })).toThrow(
      /cell: a row, a column or an area/,
    );
    expect(plan({ op: 'reparent', ids: [s.a.id], parent: grid.id, cell: { rows: 1 } })).toThrow(
      /cell\.rows: unknown/,
    );
    expect(
      plan({ op: 'reparent', ids: [s.a.id], parent: grid.id, index: 0, above: s.b.id }),
    ).toThrow(/give only one of index, above, below/);
  });
});

describe('undo of a write whose local result is approximate', () => {
  /**
   * Two identical circles: their boolean is computed locally only
   * approximately, and this fake backend stores a result of its own (as
   * Penpot may), unlike the local preview.
   */
  function approxSetup(opts: { otherWriteAfter?: boolean } = {}) {
    const s = setup();
    const c1 = circle({
      name: 'c1',
      parentId: s.board.id,
      frameId: s.board.id,
      x: 150,
      y: 150,
      width: 80,
      height: 80,
    });
    const c2 = circle({
      name: 'c2',
      parentId: s.board.id,
      frameId: s.board.id,
      x: 150,
      y: 150,
      width: 80,
      height: 80,
    });
    seed(s.client.server(s.f.id), s.p, [c1, c2]);
    s.f.data.pagesIndex[s.p]!.objects = structuredClone(
      s.client.server(s.f.id).data.pagesIndex[s.p]!.objects,
    );
    const update = s.client.updateFile.bind(s.client);
    s.client.updateFile = async (args) => {
      const res = await update(args);
      const objects = s.client.server(s.f.id).data.pagesIndex[s.p]!.objects as Record<string, any>;
      for (const o of Object.values(objects))
        if (o.type === 'bool') {
          o.content = 'M150,150L230,150L230,230L150,230Z';
          o.x = 150.5;
        }
      if (opts.otherWriteAfter)
        s.client.externalEdit(s.f.id, [
          {
            type: 'mod-obj',
            pageId: s.p,
            id: s.t.id,
            operations: [{ type: 'set', attr: 'name', val: 'T2' }],
          } as never,
        ]);
      return res;
    };
    return { ...s, c1, c2 };
  }

  it('takes the undo baseline from the server, so the undo restores the shapes', async () => {
    const s = approxSetup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.c1.id, s.c2.id], type: 'difference' }],
    });
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    expect(res.warnings?.join('\n')).toMatch(/run along each other/);
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.refused).toEqual([]);
    expect(undo.status).toBe('written');
    expect(undo.partial).toBeUndefined();
    expect(normalize({ ...s.client.server(s.f.id), revn: 0 })).toEqual(
      normalize({ ...s.f, revn: 0 }),
    );
  });

  it('with another write in between, leaves the attributes Penpot derives out of the baseline', async () => {
    const s = approxSetup({ otherWriteAfter: true });
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.c1.id, s.c2.id], type: 'exclude' }],
    });
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    expect(res.warnings?.join('\n')).toMatch(/run along each other/);
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.refused).toEqual([]);
    expect(undo.status).toBe('written');
    const objects = s.client.server(s.f.id).data.pagesIndex[s.p]!.objects as Record<string, any>;
    expect(Object.values(objects).some((o) => o.type === 'bool')).toBe(false);
    expect(objects[s.c1.id].parentId).toBe(s.board.id);
    expect(objects[s.t.id].name).toBe('T2');
  });

  it('an undo whose every part was refused is reported refused, and writes nothing', async () => {
    const s = approxSetup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.c1.id, s.c2.id], type: 'difference' }],
    });
    const res = await executeWrite({ ...s.common, plan });
    const objects = s.client.server(s.f.id).data.pagesIndex[s.p]!.objects as Record<string, any>;
    const boolId = Object.values(objects).find((o) => o.type === 'bool')!.id as string;
    s.client.externalEdit(s.f.id, [
      {
        type: 'mod-obj',
        pageId: s.p,
        id: boolId,
        operations: [{ type: 'set', attr: 'name', val: 'Theirs' }],
      } as never,
    ]);
    const revn = s.client.server(s.f.id).revn;
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.status).toBe('refused');
    expect(undo.refused.join('\n')).toMatch(/changed since it was read/);
    expect(s.client.server(s.f.id).revn).toBe(revn);
    expect(s.client.server(s.f.id).data.pagesIndex[s.p]!.objects[boolId as never]).toBeDefined();
  });
});
