/**
 * Patch mode: a new `grid-template-columns` / `-rows` track count moves the
 * grid's cells as Penpot's add / remove track does; the children of cut
 * cells are re-placed (warned) and the layout pass puts them there.
 */
import { describe, expect, it } from 'vitest';
import { executeWrite, ReplicaStore, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import {
  FakePenpotClient,
  frame,
  makeFile,
  rect,
  seed,
  uuid,
} from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;
const fr = { type: 'flex', value: 1 };

/** The grid, inside an `Outer` board when `outer` is set. */
function scene(outer?: Uuid) {
  const file = makeFile();
  const g = uuid();
  const parent = outer ? { parentId: outer, frameId: outer } : {};
  const kids = ['A', 'B', 'C', 'D'].map(() => uuid());
  const cells: Rec = {};
  kids.forEach((k, i) => {
    const id = uuid();
    cells[id] = {
      id,
      row: 1,
      column: i + 1,
      rowSpan: 1,
      columnSpan: 1,
      position: 'manual',
      alignSelf: 'auto',
      justifySelf: 'auto',
      shapes: [k],
    };
  });
  const grid = frame({
    id: g,
    name: 'Stats',
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    layout: 'grid',
    layoutGridDir: 'row',
    layoutGridColumns: [fr, fr, fr, fr],
    layoutGridRows: [{ type: 'fixed', value: 50 }],
    layoutGridCells: cells,
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyItems: 'start',
    ...parent,
  });
  const rects = kids.map((id, i) =>
    rect({
      id,
      name: 'ABCD'[i]!,
      x: i * 100,
      y: 0,
      width: 40,
      height: 40,
      parentId: g,
      frameId: g,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    }),
  );
  const wrap = outer
    ? [frame({ id: outer, name: 'Outer', x: 0, y: 0, width: 600, height: 300 })]
    : [];
  seed(file, file.pageId, [...wrap, grid, ...[...rects].reverse()]);
  return { file, g, kids };
}

async function patch(file: ReplicaFile & { pageId: Uuid }, g: Uuid, from: string, to: string) {
  const markup = await toEditableMarkup(file, [g], { pageId: file.pageId });
  expect(markup).toContain(from);
  return planMarkupPatch({
    file,
    pageId: file.pageId,
    target: g,
    markup: markup.replace(from, to),
    measureText: sameSizeText,
  });
}

/** A grid of `rows` × `cols` 1fr tracks holding the named rects at their cells; free slots get auto cells. */
function gridScene(
  rows: number,
  cols: number,
  items: Array<[string, number, number, number?, number?]>,
) {
  const file = makeFile();
  const g = uuid();
  const ids: Record<string, Uuid> = {};
  const cells: Rec = {};
  const held = new Set<string>();
  for (const [name, row, column, rowSpan = 1, columnSpan = 1] of items) {
    const k = uuid();
    ids[name] = k;
    const id = uuid();
    cells[id] = {
      id,
      row,
      column,
      rowSpan,
      columnSpan,
      position: 'manual',
      alignSelf: 'auto',
      justifySelf: 'auto',
      shapes: [k],
    };
    for (let i = row; i < row + rowSpan; i++)
      for (let j = column; j < column + columnSpan; j++) held.add(`${i},${j}`);
  }
  for (let i = 1; i <= rows; i++)
    for (let j = 1; j <= cols; j++) {
      if (held.has(`${i},${j}`)) continue;
      const id = uuid();
      cells[id] = {
        id,
        row: i,
        column: j,
        rowSpan: 1,
        columnSpan: 1,
        position: 'auto',
        alignSelf: 'auto',
        justifySelf: 'auto',
        shapes: [],
      };
    }
  const grid = frame({
    id: g,
    name: 'Cards',
    x: 0,
    y: 0,
    width: 100 * cols,
    height: 50 * rows,
    layout: 'grid',
    layoutGridDir: 'row',
    layoutGridColumns: Array.from({ length: cols }, () => fr),
    layoutGridRows: Array.from({ length: rows }, () => ({ type: 'fixed', value: 50 })),
    layoutGridCells: cells,
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyItems: 'start',
  });
  const rects = items.map(([name, row, column]) =>
    rect({
      id: ids[name]!,
      name,
      x: (column - 1) * 100,
      y: (row - 1) * 50,
      width: 40,
      height: 40,
      parentId: g,
      frameId: g,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    }),
  );
  seed(file, file.pageId, [grid, ...[...rects].reverse()]);
  return { file, g, ids };
}

describe('patch: grid track count', () => {
  it('4 → 2 columns adds a row for the cut children, 2 → 3 adds empty cells', async () => {
    const { file, g, kids } = scene();
    const plan = await patch(
      file,
      g,
      'grid-template-columns:1fr 1fr 1fr 1fr',
      'grid-template-columns:1fr 1fr',
    );
    expect(plan.warnings.join('\n')).toMatch(/added 1 row \(50px\) for the children left/);
    expect(plan.warnings.join('\n')).toMatch(
      /2 children lost their cell and were auto-placed: "C" row 1, column 3 → row 2, column 1; "D" row 1, column 4 → row 2, column 2/,
    );
    const client = new FakePenpotClient([file]);
    const store = new ReplicaStore(client);
    const res = await executeWrite({
      client,
      store,
      fileId: file.id,
      plan,
      journal: null,
      lock: false,
      validate: null,
    });
    expect(res.status, (res.warnings ?? []).join('\n')).toBe('written');
    const after = await store.get(file.id);
    const objs = pageObjects(after, file.pageId) as Record<string, Rec>;
    expect(objs[g]!['layoutGridColumns']).toHaveLength(2);
    expect(objs[g]!['layoutGridRows']).toHaveLength(2);
    const box = (id: Uuid) => objs[id]!['selrect'] as { x: number; y: number };
    const [a, b, c, d] = kids.map(box);
    expect([a!.x, a!.y, b!.x, b!.y]).toEqual([0, 0, 200, 0]);
    expect([c!.x, c!.y, d!.x, d!.y]).toEqual([0, 50, 200, 50]);

    // then 3 columns: new empty cells, the children keep their cells
    const file2 = after as ReplicaFile & { pageId: Uuid };
    file2.pageId = file.pageId;
    const plan2 = await patch(
      file2,
      g,
      'grid-template-columns:1fr 1fr',
      'grid-template-columns:1fr 1fr 1fr',
    );
    expect(plan2.warnings.join('\n')).not.toMatch(/lost/);
    const cells = Object.values(
      (plan2.changes.find((ch: Rec) => ch['id'] === g) as Rec)['operations'].find(
        (o: Rec) => o['attr'] === 'layoutGridCells',
      ).val as Rec,
    );
    expect(cells).toHaveLength(6);
    expect(
      cells
        .filter((x) => x['shapes'].length)
        .map((x) => `${x.row},${x.column}`)
        .sort(),
    ).toEqual(['1,1', '1,2', '2,1', '2,2']);
  });

  it('a cut column whose child the same patch deletes adds no row', async () => {
    const { file, g, kids } = scene();
    const markup = await toEditableMarkup(file, [g], { pageId: file.pageId });
    const d = markup.split('\n').filter((l) => l.includes(`data-id="${kids[3]}"`));
    expect(d).toHaveLength(1);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: g,
      markup: markup
        .replace('grid-template-columns:1fr 1fr 1fr 1fr', 'grid-template-columns:1fr 1fr 1fr')
        .replace(`${d[0]}\n`, ''),
      measureText: sameSizeText,
      prune: true,
    });
    expect(plan.warnings.join('\n')).not.toMatch(/added|auto-placed/);
    const ops = (plan.changes.find((ch: Rec) => ch['id'] === g) as Rec)['operations'] as Rec[];
    expect(ops.find((o) => o['attr'] === 'layoutGridRows')?.val ?? [{}]).toHaveLength(1);
    const cells = Object.values(ops.find((o) => o['attr'] === 'layoutGridCells')!.val as Rec);
    expect(cells).toHaveLength(3);
    expect(cells.flatMap((c) => c['shapes'])).not.toContain(kids[3]);
    expect(plan.changes.some((ch: Rec) => ch['type'] === 'del-obj' && ch['id'] === kids[3])).toBe(
      true,
    );
  });

  it('a cut column whose child the same patch moves out of the grid adds no row', async () => {
    const outer = uuid();
    const { file, g, kids } = scene(outer);
    const markup = await toEditableMarkup(file, [outer], { pageId: file.pageId });
    const lines = markup.split('\n');
    const i = lines.findIndex((l) => l.includes(`data-id="${kids[3]}"`));
    const [dLine] = lines.splice(i, 1);
    // D becomes the grid's sibling: just before Outer's closing tag (the last line)
    lines.splice(lines.length - 1, 0, dLine!);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: outer,
      markup: lines
        .join('\n')
        .replace('grid-template-columns:1fr 1fr 1fr 1fr', 'grid-template-columns:1fr 1fr 1fr'),
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).not.toMatch(/added|auto-placed/);
    const ops = (plan.changes.find((ch: Rec) => ch['id'] === g) as Rec)['operations'] as Rec[];
    const cells = Object.values(ops.find((o) => o['attr'] === 'layoutGridCells')!.val as Rec);
    expect(cells).toHaveLength(3);
    expect(cells.flatMap((c) => c['shapes'])).not.toContain(kids[3]);
    expect(
      plan.changes.some(
        (ch: Rec) =>
          ch['type'] === 'mov-objects' &&
          ch['parentId'] === outer &&
          ch['shapes'].includes(kids[3]),
      ),
    ).toBe(true);
  });

  it('removing every track is refused', async () => {
    const { file, g } = scene();
    await expect(patch(file, g, 'grid-template-columns:1fr 1fr 1fr 1fr;', '')).rejects.toThrow(
      /grid-template-columns needs at least one track/,
    );
  });
});

describe('patch: new children of a grid board', () => {
  async function run(
    file: ReplicaFile & { pageId: Uuid },
    plan: Awaited<ReturnType<typeof planMarkupPatch>>,
  ) {
    const client = new FakePenpotClient([file]);
    const store = new ReplicaStore(client);
    const res = await executeWrite({
      client,
      store,
      fileId: file.id,
      plan,
      journal: null,
      lock: false,
      validate: null,
    });
    expect(res.status, (res.warnings ?? []).join('\n')).toBe('written');
    return pageObjects(await store.get(file.id), file.pageId) as Record<string, Rec>;
  }
  const cellOf = (objs: Record<string, Rec>, g: Uuid, id: Uuid) =>
    Object.values(objs[g]!['layoutGridCells'] as Record<string, Rec>).find((c) =>
      (c['shapes'] as string[]).includes(id),
    );
  async function add(el: string) {
    const { file, g, kids } = scene();
    const markup = await toEditableMarkup(file, [g], { pageId: file.pageId });
    const last = new RegExp(`<div data-id="${kids[3]}"[^>]*></div>`).exec(markup)![0];
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: g,
      markup: markup.replace(last, `${last}${el}`),
      measureText: sameSizeText,
    });
    return { g, kids, warnings: plan.warnings, objs: await run(file, plan) };
  }

  it('a full grid gets a new row for a new child (next free cell)', async () => {
    const { g, objs, warnings } = await add(
      '<div data-name="E" style="width:40px;height:40px;background:#000"></div>',
    );
    const e = Object.values(objs).find((o) => o['name'] === 'E')!;
    expect(cellOf(objs, g, e['id'])).toMatchObject({ row: 2, column: 1 });
    expect(objs[g]!['layoutGridRows']).toHaveLength(2);
    // said as the import says it
    expect(warnings.join('\n')).toMatch(
      /"Stats".*grid-template-rows has 1 row, the items need 2: 1 row \(auto\) added after them \("E" \(rect, new\)\)/,
    );
  });

  it('grid-row / grid-column on the new element pick its cell (spans merge free cells)', async () => {
    const { g, objs, warnings } = await add(
      '<div data-name="Wide" style="grid-row:3;grid-column:2 / span 2;width:40px;height:40px;background:#000"></div>',
    );
    expect(warnings.join('\n')).toMatch(
      /grid-template-rows has 1 row, the items need 3: 2 rows \(auto\) added after them \("Wide" \(rect, new\)\)/,
    );
    const wide = Object.values(objs).find((o) => o['name'] === 'Wide')!;
    expect(cellOf(objs, g, wide['id'])).toMatchObject({
      row: 3,
      column: 2,
      columnSpan: 2,
      position: 'manual',
    });
    expect(objs[g]!['layoutGridRows']).toHaveLength(3);
  });

  it('negative lines count from the last track; a span without a start line keeps its span', async () => {
    const { g, objs } = await add(
      '<div data-name="Last" style="grid-row:-1;grid-column:-2;width:40px;height:40px;background:#000"></div>',
    );
    const last = Object.values(objs).find((o) => o['name'] === 'Last')!;
    // one row: line -1 is line 2 (a new row), column line -2 is line 4
    expect(cellOf(objs, g, last['id'])).toMatchObject({ row: 2, column: 4 });

    const { file, g: g2, kids } = scene();
    const markup = await toEditableMarkup(file, [g2], { pageId: file.pageId });
    const d = new RegExp(`<div data-id="${kids[3]}"[^>]*></div>`).exec(markup)![0];
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: g2,
      markup: markup.replace(
        d,
        `${d}<div data-name="S" style="grid-column:span 2;width:40px;height:40px;background:#000"></div>`,
      ),
      measureText: sameSizeText,
    });
    // auto placed where two free cells side by side are, as CSS
    const objs2 = await run(file, plan);
    const sId = Object.values(objs2).find((o) => o['name'] === 'S')!['id'];
    expect(cellOf(objs2, g2, sId)).toMatchObject({ row: 2, column: 1, columnSpan: 2 });
    expect(plan.warnings.join('\n')).not.toMatch(/span 2/);
  });

  it('a new element without placement takes the cell CSS auto-placement gives it', async () => {
    const { g, objs } = await add(
      '<div data-name="N1" style="grid-row:2;grid-column:2;width:40px;height:40px;background:#000"></div><div data-name="N2" style="width:40px;height:40px;background:#000"></div>',
    );
    const id = (n: string) => Object.values(objs).find((o) => o['name'] === n)!['id'];
    expect(cellOf(objs, g, id('N1'))).toMatchObject({ row: 2, column: 2 });
    // N1 is placed first (definite), N2 auto-placed from the grid's start:
    // the first free cell (2, 1), as the browser draws it
    expect(cellOf(objs, g, id('N2'))).toMatchObject({ row: 2, column: 1 });
  });

  it('verifier B5 F2: new children skip to a hole first, sparse, and a full-width one goes below', async () => {
    // N0 takes row 3 / column 1, leaving row 2 free; Chromium puts N1, N2 at
    // (2, 1), (2, 2) and the 1 / -1 one at row 4 (the cursor is past column 1
    // of row 3, which N0 holds). The old rule put N1 after N0, at (3, 2).
    const { g, objs, warnings } = await add(
      '<div data-name="N0" style="grid-row:3;grid-column:1;width:40px;height:40px;background:#000"></div>' +
        '<div data-name="N1" style="width:40px;height:40px;background:#111"></div>' +
        '<div data-name="N2" style="width:40px;height:40px;background:#222"></div>' +
        '<div data-name="N3" style="grid-column:1 / -1;width:40px;height:40px;background:#333"></div>',
    );
    const id = (n: string) => Object.values(objs).find((o) => o['name'] === n)!['id'];
    expect(cellOf(objs, g, id('N0'))).toMatchObject({ row: 3, column: 1 });
    expect(cellOf(objs, g, id('N1'))).toMatchObject({ row: 2, column: 1 });
    expect(cellOf(objs, g, id('N2'))).toMatchObject({ row: 2, column: 2 });
    expect(cellOf(objs, g, id('N3'))).toMatchObject({ row: 4, column: 1, columnSpan: 4 });
    expect(warnings.join('\n')).not.toMatch(/taken/);
  });

  it('a far grid-row is refused at once, past the safety bound; any row within it is written', async () => {
    const t0 = Date.now();
    await expect(
      add(
        '<div data-name="Far" style="grid-row:1000000000;grid-column:1;width:40px;height:40px;background:#000"></div>',
      ),
    ).rejects.toThrow(
      /cell row 1000000000 is past row 1000, the most a grid of 4 columns can have \(at most 1000 rows and 20000 cells: a safety bound\)/,
    );
    expect(Date.now() - t0).toBeLessThan(5000);
    const { g, objs } = await add(
      '<div data-name="Low" style="grid-row:104;grid-column:1;width:40px;height:40px;background:#000"></div>',
    );
    expect(objs[g]!['layoutGridRows']).toHaveLength(104);
  });

  it('an invalid grid line is dropped with a warning, as CSS drops it; the rest applies', async () => {
    // [declarations, the cell it lands in, the warning]
    const cases: Array<[string, [number, number], RegExp]> = [
      ['grid-row:0;grid-column:2', [2, 2], /"Bad".*grid-row: 0 is not a grid line .*; dropped/],
      ['grid-row:2.5', [2, 1], /"Bad".*grid-row: 2\.5 is not a grid line/],
      ['grid-column:abc;grid-row:3', [3, 1], /"Bad".*grid-column: abc is not a grid line/],
      ['grid-row:-20', [2, 1], /"Bad".*grid-row: -20 is before the first line of a grid of 1 row/],
      ['grid-row:1 / span 0', [2, 1], /"Bad".*grid-row: 1 \/ span 0 is not a grid line/],
      ['grid-area:1 / 0', [2, 1], /"Bad".*grid-area: 1 \/ 0 is not a grid line/],
      // the -end longhands alone
      ['grid-row-end:0', [2, 1], /"Bad".*grid-row-end: 0 is not a grid line/],
      ['grid-column-end:span 0', [2, 1], /"Bad".*grid-column-end: span 0 is not a grid line/],
      // only the bad longhand goes: row 2 stays
      ['grid-row-start:2;grid-row-end:abc;grid-column:3', [2, 3], /"Bad".*grid-row-end: abc/],
      ['grid-area:2 / 1 / span 0 / 2', [2, 1], /"Bad".*grid-area: 2 \/ 1 \/ span 0 \/ 2 is not/],
      ['grid-row:span 3 / 2', [2, 1], /"Bad".*grid-row: span 3 \/ 2 starts before the first line/],
    ];
    for (const [decl, [row, column], msg] of cases) {
      const { g, objs, warnings } = await add(
        `<div data-name="Bad" style="${decl};width:40px;height:40px;background:#000"></div>`,
      );
      const bad = Object.values(objs).find((o) => o['name'] === 'Bad')!;
      expect(cellOf(objs, g, bad['id']), decl).toMatchObject({ row, column });
      expect(warnings.join('\n'), decl).toMatch(msg);
    }
  });

  it('a span on a taken spot keeps its span; a huge span is refused at once; an invalid repeat keeps the valid one', async () => {
    const { g, objs, warnings } = await add(
      '<div data-name="Tile" style="grid-row:1 / span 2;grid-column:2 / span 2;width:40px;height:40px;background:#000"></div>' +
        '<div data-name="Rep" style="grid-row:14;grid-row:abc;grid-column:2;width:40px;height:40px;background:#000"></div>',
    );
    const id = (n: string) => Object.values(objs).find((o) => o['name'] === n)!['id'];
    expect(cellOf(objs, g, id('Tile'))).toMatchObject({
      row: 2,
      column: 1,
      rowSpan: 2,
      columnSpan: 2,
    });
    expect(warnings.join('\n')).toMatch(
      /"Tile".*cell row 1 \/ column 2 is taken or crosses another cell; placed with its 2 × 2 span in the next free cells \(row 2, column 1\)/,
    );
    // CSS keeps grid-row: 14 (the invalid later one is dropped alone)
    expect(cellOf(objs, g, id('Rep'))).toMatchObject({ row: 14, column: 2 });
    expect(warnings.join('\n')).toMatch(/"Rep".*grid-row: abc is not a grid line/);

    const t0 = Date.now();
    await expect(
      add(
        '<div data-name="Huge" style="grid-row:span 100000000;width:40px;height:40px;background:#000"></div>',
      ),
    ).rejects.toThrow(/cell row 100000001 is past row 1000/); // from row 2, as CSS places it
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('moving an existing element to another cell: as edit reorder {cell}', async () => {
    const { file, g, kids } = scene();
    const markup = await toEditableMarkup(file, [g], { pageId: file.pageId });
    const tagOf = (k: Uuid) => new RegExp(`<div data-id="${k}"[^>]*>`).exec(markup)![0];
    const place = (tag: string, row: number, column: number) => {
      const to = tag
        .replace(/grid-row-start: *\d+/, `grid-row-start: ${row}`)
        .replace(/grid-column-start: *\d+/, `grid-column-start: ${column}`);
      expect(to).not.toBe(tag);
      return to;
    };
    const a = tagOf(kids[0]!);
    const b = tagOf(kids[1]!);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: g,
      // A to row 2 / column 3; B to D's cell (taken): the next free cell, warned
      markup: markup.replace(a, place(a, 2, 3)).replace(b, place(b, 1, 4)),
      measureText: sameSizeText,
    });
    const objs = await run(file, plan);
    const holding = (id: Uuid) =>
      Object.values(objs[g]!['layoutGridCells'] as Record<string, Rec>).filter((c) =>
        (c['shapes'] as string[]).includes(id),
      );
    expect(cellOf(objs, g, kids[0]!)).toMatchObject({ row: 2, column: 3, position: 'manual' });
    expect(holding(kids[0]!)).toHaveLength(1);
    expect(objs[g]!['layoutGridRows']).toHaveLength(2);
    expect(plan.warnings.join('\n')).toMatch(
      /grid-template-rows has 1 row, the items need 2: 1 row \(auto\) added after them \("B" \(rect [0-9a-f]+\)\)/,
    );
    expect(cellOf(objs, g, kids[1]!)).toMatchObject({ row: 2, column: 1 });
    expect(holding(kids[1]!)).toHaveLength(1);
    expect(plan.warnings.join('\n')).toMatch(
      /"B".*cell row 1 \/ column 4 is taken or crosses another cell; placed in the next free cell \(row 2, column 1\)/,
    );
    expect(plan.warnings.join('\n')).not.toMatch(/"A"/);
  });

  /** The editable markup with each named child's grid lines replaced by `to` (`grid-row-start: 2; …`). */
  async function moveCells(
    file: ReplicaFile & { pageId: Uuid },
    g: Uuid,
    ids: Record<string, Uuid>,
    moves: Record<string, string>,
  ) {
    let markup = await toEditableMarkup(file, [g], { pageId: file.pageId });
    for (const [name, to] of Object.entries(moves)) {
      const tag = new RegExp(`<div data-id="${ids[name]}"[^>]*>`).exec(markup)![0];
      const next = tag.replace(/(grid-(row|column)-(start|end): *[^;"]+;?)+/, `${to};`);
      expect(next, name).not.toBe(tag);
      markup = markup.replace(tag, next);
    }
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: g,
      markup,
      measureText: sameSizeText,
    });
    return { plan, objs: await run(file, plan) };
  }
  const place = (objs: Record<string, Rec>, g: Uuid, id: Uuid) => {
    const c = cellOf(objs, g, id)!;
    return `${c['row']}/${c['column']} ${c['rowSpan']}x${c['columnSpan']}`;
  };

  it("moves of one patch apply together: a swap and a cycle take each other's cells", async () => {
    const { file, g, ids } = gridScene(1, 4, [
      ['A', 1, 1],
      ['B', 1, 2],
      ['C', 1, 3],
      ['D', 1, 4],
    ]);
    const { plan, objs } = await moveCells(file, g, ids, {
      A: 'grid-row-start:1;grid-column-start:2',
      B: 'grid-row-start:1;grid-column-start:1',
      C: 'grid-row-start:1;grid-column-start:4',
      D: 'grid-row-start:1;grid-column-start:3',
    });
    expect(plan.warnings.filter((w) => /cell|row|column/.test(w))).toEqual([]);
    expect(place(objs, g, ids['A']!)).toBe('1/2 1x1');
    expect(place(objs, g, ids['B']!)).toBe('1/1 1x1');
    expect(place(objs, g, ids['C']!)).toBe('1/4 1x1');
    expect(place(objs, g, ids['D']!)).toBe('1/3 1x1');
    expect(objs[g]!['layoutGridRows']).toHaveLength(1);
  });

  it('a spanning layer leaves its cells to layers the same patch moves there; no row is added', async () => {
    // A spans row 1 / columns 1-2; it moves down, C and D take its two cells
    const { file, g, ids } = gridScene(2, 3, [
      ['A', 1, 1, 1, 2],
      ['B', 1, 3],
      ['C', 2, 1],
      ['D', 2, 2],
    ]);
    const { plan, objs } = await moveCells(file, g, ids, {
      A: 'grid-row-start:2;grid-column-start:1;grid-column-end:span 2',
      C: 'grid-row-start:1;grid-column-start:2',
      D: 'grid-row-start:1;grid-column-start:1',
    });
    expect(plan.warnings.filter((w) => /cell|row|column/.test(w))).toEqual([]);
    expect(place(objs, g, ids['A']!)).toBe('2/1 1x2');
    expect(place(objs, g, ids['C']!)).toBe('1/2 1x1');
    expect(place(objs, g, ids['D']!)).toBe('1/1 1x1');
    expect(place(objs, g, ids['B']!)).toBe('1/3 1x1');
    expect(objs[g]!['layoutGridRows']).toHaveLength(2);
    const cells = Object.values(objs[g]!['layoutGridCells'] as Record<string, Rec>);
    // the grid is tiled: 2 × 3 slots, no overlap
    const slots = cells.flatMap((c) =>
      Array.from(
        { length: c['rowSpan'] * c['columnSpan'] },
        (_, k) =>
          `${c['row'] + Math.floor(k / c['columnSpan'])},${c['column'] + (k % c['columnSpan'])}`,
      ),
    );
    expect(new Set(slots).size).toBe(slots.length);
    expect(slots).toHaveLength(6);
  });

  it('a free spanning cell left by an earlier write is not "taken": a layer moved into part of it splits it', async () => {
    // row 1 / columns 1-2 is one free merged cell (its layer moved away before)
    const { file, g, ids } = gridScene(2, 3, [
      ['B', 1, 3],
      ['C', 2, 1],
    ]);
    const cells = (file.data.pagesIndex[file.pageId]!.objects[g] as Rec)[
      'layoutGridCells'
    ] as Record<string, Rec>;
    for (const [k, c] of Object.entries(cells))
      if (c['row'] === 1 && c['column'] === 2) delete cells[k];
    Object.values(cells).find((c) => c['row'] === 1 && c['column'] === 1)!['columnSpan'] = 2;
    const { plan, objs } = await moveCells(file, g, ids, {
      C: 'grid-row-start:1;grid-column-start:2',
    });
    expect(plan.warnings.filter((w) => /cell|row|column/.test(w))).toEqual([]);
    expect(place(objs, g, ids['C']!)).toBe('1/2 1x1');
    const free11 = Object.values(objs[g]!['layoutGridCells'] as Record<string, Rec>).find(
      (c) => c['row'] === 1 && c['column'] === 1,
    )!;
    expect(free11).toMatchObject({ rowSpan: 1, columnSpan: 1, shapes: [] });
  });

  it('a move onto a layer that stays is still warned (the next free cell)', async () => {
    const { file, g, ids } = gridScene(1, 3, [
      ['A', 1, 1],
      ['B', 1, 2],
    ]);
    const { plan, objs } = await moveCells(file, g, ids, {
      A: 'grid-row-start:1;grid-column-start:2',
    });
    expect(plan.warnings.join('\n')).toMatch(/"A".*cell row 1 \/ column 2 is taken/);
    expect(place(objs, g, ids['B']!)).toBe('1/2 1x1');
  });

  it('lines given end first are swapped as CSS does; an end line alone places the track before it', async () => {
    const { g, objs } = await add(
      '<div data-name="Rev" style="grid-column:-1 / -3;grid-row:9;width:40px;height:40px;background:#000"></div>' +
        '<div data-name="Up" style="grid-row:4 / 2;grid-column:1;width:40px;height:40px;background:#000"></div>' +
        '<div data-name="End" style="grid-row-end:5;grid-column-end:3;width:40px;height:40px;background:#000"></div>',
    );
    const id = (n: string) => Object.values(objs).find((o) => o['name'] === n)!['id'];
    // 4 columns: line -1 is 5, -3 is 3 → columns 3-4; row 9 grows the grid
    expect(cellOf(objs, g, id('Rev'))).toMatchObject({ row: 9, column: 3, columnSpan: 2 });
    expect(objs[g]!['layoutGridRows']).toHaveLength(9);
    expect(cellOf(objs, g, id('Up'))).toMatchObject({ row: 2, column: 1, rowSpan: 2 });
    expect(cellOf(objs, g, id('End'))).toMatchObject({ row: 4, column: 2 });
  });
});
