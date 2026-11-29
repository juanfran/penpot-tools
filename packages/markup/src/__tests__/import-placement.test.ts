import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type Shape, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport, type MarkupImportInput } from '../import.ts';
import { pageObjects, rootIdOf } from '../shapes.ts';

const box = (name: string) =>
  `<div data-name="${name}" style="width:40px;height:40px;background:#ff0000"></div>`;

/**
 * Flex boards `Row` and `Col` with items A, B (visual order; Penpot stores
 * them back to front: `shapes` = [B, A]), a 2×2 grid with A in the first
 * cell, and a plain board.
 */
function fixture() {
  const file = makeFile();
  const ids = {
    row: uuid(),
    col: uuid(),
    rowA: uuid(),
    rowB: uuid(),
    colA: uuid(),
    colB: uuid(),
    grid: uuid(),
    gridA: uuid(),
    plain: uuid(),
    plainA: uuid(),
  };
  const flex = (id: Uuid, name: string, dir: string, x: number) =>
    frame({
      id,
      name,
      x,
      y: 0,
      width: 400,
      height: 400,
      layout: 'flex',
      layoutFlexDir: dir,
      layoutGap: { rowGap: 10, columnGap: 10 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutAlignItems: 'start',
      layoutJustifyContent: 'start',
      layoutWrapType: 'nowrap',
    });
  const item = (id: Uuid, name: string, parent: Uuid, x: number, y: number) =>
    rect({
      id,
      name,
      x,
      y,
      width: 40,
      height: 40,
      parentId: parent,
      frameId: parent,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
  const cell = (row: number, column: number, shapes: Uuid[]) => ({
    id: `${row}-${column}`,
    row,
    column,
    rowSpan: 1,
    columnSpan: 1,
    position: 'auto',
    alignSelf: 'auto',
    justifySelf: 'auto',
    shapes,
  });
  const cells = {
    '1-1': cell(1, 1, [ids.gridA]),
    '1-2': cell(1, 2, []),
    '2-1': cell(2, 1, []),
    '2-2': cell(2, 2, []),
  };
  seed(file, file.pageId, [
    flex(ids.row, 'Row', 'row', 0),
    item(ids.rowB, 'B', ids.row, 50, 0),
    item(ids.rowA, 'A', ids.row, 0, 0),
    flex(ids.col, 'Col', 'column', 500),
    item(ids.colB, 'B', ids.col, 500, 50),
    item(ids.colA, 'A', ids.col, 500, 0),
    frame({
      id: ids.grid,
      name: 'Grid',
      x: 1000,
      y: 0,
      width: 200,
      height: 200,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: cells,
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    }),
    item(ids.gridA, 'A', ids.grid, 1000, 0),
    frame({ id: ids.plain, name: 'Plain', x: 1500, y: 0, width: 300, height: 300 }),
    item(ids.plainA, 'A', ids.plain, 1500, 0),
  ] as Shape[]);
  return { file, ids };
}

type Fixture = ReturnType<typeof fixture>;

async function importInto(
  f: Fixture,
  parentId: Uuid,
  markup: string,
  extra: Partial<MarkupImportInput> = {},
) {
  const plan = await planMarkupImport({
    file: f.file,
    pageId: f.file.pageId,
    parentId,
    markup,
    build: { autoLoadFonts: false },
    ...extra,
  });
  const post = simulate(f.file, plan.changes).post;
  const objects = pageObjects(post, f.file.pageId);
  const byName = (name: string) =>
    Object.values(objects).find((o) => o['name'] === name && plan.rootIds.includes(o.id as Uuid))!
      .id as Uuid;
  /** Children in visual order (Penpot lays a row/column out from the end of `shapes`). */
  const visual = () => [...(objects[parentId]!['shapes'] as Uuid[])].reverse();
  return { plan, post, objects, byName, visual };
}

describe('planMarkupImport into a board', () => {
  it('a flex row takes the import as its last item, and the layout pass puts it there', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.row, box('New'));
    const id = r.byName('New');
    expect(r.visual()).toEqual([f.ids.rowA, f.ids.rowB, id]);
    expect(r.plan.landed).toEqual([`"New" ${id}: item 3 of 3 of flex row "Row"`]);
    // withLayout re-lays out the target: New is right of B.
    const lay = await withLayout(f.file, r.plan.changes);
    const laid = pageObjects(simulate(f.file, lay.changes).post, f.file.pageId);
    expect(laid[id]!['x']).toBe(100);
    expect(laid[f.ids.rowA]!['x']).toBe(0);
  });

  it('a flex column takes the import as its last item', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.col, box('New'));
    expect(r.visual()).toEqual([f.ids.colA, f.ids.colB, r.byName('New')]);
  });

  it('index 0 is the first item; -1 the last', async () => {
    const f = fixture();
    const first = await importInto(f, f.ids.row, box('New'), { index: 0 });
    expect(first.visual()).toEqual([first.byName('New'), f.ids.rowA, f.ids.rowB]);
    const last = await importInto(f, f.ids.row, box('New'), { index: -1 });
    expect(last.visual()).toEqual([f.ids.rowA, f.ids.rowB, last.byName('New')]);
  });

  it('above X is right before X, below X right after it', async () => {
    const f = fixture();
    const above = await importInto(f, f.ids.row, box('New'), { above: f.ids.rowB });
    expect(above.visual()).toEqual([f.ids.rowA, above.byName('New'), f.ids.rowB]);
    const below = await importInto(f, f.ids.row, box('New'), { below: f.ids.rowA });
    expect(below.visual()).toEqual([f.ids.rowA, below.byName('New'), f.ids.rowB]);
  });

  it('refuses a sibling that is not a child of the target, and two placements', async () => {
    const f = fixture();
    await expect(importInto(f, f.ids.row, box('New'), { above: f.ids.colA })).rejects.toThrow(
      /is not a child of "Row"/,
    );
    await expect(
      importInto(f, f.ids.row, box('New'), { index: 0, above: f.ids.rowA }),
    ).rejects.toThrow(/only one of index, above, below/);
  });

  it('several top-level elements become children of the flex board in document order', async () => {
    const f = fixture();
    const html = box('N1') + box('N2') + box('N3');
    const end = await importInto(f, f.ids.row, html);
    const [n1, n2, n3] = ['N1', 'N2', 'N3'].map(end.byName);
    expect(end.plan.rootIds).toHaveLength(3);
    expect(end.visual()).toEqual([f.ids.rowA, f.ids.rowB, n1, n2, n3]);
    for (const id of [n1, n2, n3]) expect(end.objects[id!]!['parentId']).toBe(f.ids.row);

    const mid = await importInto(f, f.ids.col, html, { above: f.ids.colB });
    const [m1, m2, m3] = ['N1', 'N2', 'N3'].map(mid.byName);
    expect(mid.visual()).toEqual([f.ids.colA, m1, m2, m3, f.ids.colB]);
  });

  it('a row-reverse board keeps document order too', async () => {
    const f = fixture();
    const row = pageObjects(f.file, f.file.pageId)[f.ids.row]!;
    row['layoutFlexDir'] = 'row-reverse';
    // row-reverse lays `shapes` out from the start: visual = `shapes`
    row['shapes'] = [f.ids.rowA, f.ids.rowB];
    const r = await importInto(f, f.ids.row, box('N1') + box('N2'));
    const shapes = r.objects[f.ids.row]!['shapes'] as Uuid[];
    expect(shapes).toEqual([f.ids.rowA, f.ids.rowB, r.byName('N1'), r.byName('N2')]);
  });

  it('a grid board puts each import in the next free cell, reading order', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.grid, box('N1') + box('N2'));
    const cells = r.objects[f.ids.grid]!['layoutGridCells'] as Record<string, { shapes: Uuid[] }>;
    expect(cells['1-2']!.shapes).toEqual([r.byName('N1')]);
    expect(cells['2-1']!.shapes).toEqual([r.byName('N2')]);
    expect(r.plan.landed[0]).toMatch(/grid "Grid", row 1 column 2$/);
    expect(r.plan.preconditions[0]!.attrs).toContain('layoutGridCells');
  });

  it('a plain board takes the imports on top, in document order', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.plain, box('N1') + box('N2'));
    const shapes = r.objects[f.ids.plain]!['shapes'] as Uuid[];
    expect(shapes).toEqual([f.ids.plainA, r.byName('N1'), r.byName('N2')]);
    expect(r.plan.landed.at(-1)).toMatch(/: on top in "Plain"$/);
    const back = await importInto(f, f.ids.plain, box('New'), { index: 0 });
    expect((back.objects[f.ids.plain]!['shapes'] as Uuid[])[0]).toBe(back.byName('New'));
  });
});

describe('planMarkupImport on the page', () => {
  it('several top-level elements still become one board, on top', async () => {
    const f = fixture();
    const plan = await planMarkupImport({
      file: f.file,
      pageId: f.file.pageId,
      markup: box('N1') + box('N2'),
      build: { autoLoadFonts: false },
    });
    expect(plan.rootIds).toHaveLength(1);
    expect(plan.changes.some((c) => 'index' in c)).toBe(false);
    const objects = pageObjects(simulate(f.file, plan.changes).post, f.file.pageId);
    const root = objects[rootIdOf(objects)]!;
    const board = objects[plan.rootIds[0]!]!;
    expect((root['shapes'] as Uuid[]).at(-1)).toBe(board.id);
    expect(board).toMatchObject({ type: 'frame', name: 'New design' });
    expect((board['shapes'] as Uuid[]).map((id) => objects[id]!['name'])).toEqual(['N1', 'N2']);
    expect(plan.landed).toEqual([`"New design" ${board.id}: on top in the page`]);
  });
});
