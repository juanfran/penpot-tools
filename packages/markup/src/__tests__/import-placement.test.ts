import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type Shape, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { describeLanded, planMarkupImport, type MarkupImportInput } from '../import.ts';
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
    expect(r.plan.landed[0]).toMatch(
      new RegExp(`^"New" ${id}: item 3 of 3 of flex row "Row" · at `),
    );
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

  it('stretched / filling roots take the board width, and are not warned about the viewport', async () => {
    const f = fixture();
    const r = await importInto(
      f,
      f.ids.col,
      `<div data-name="Wide" style="display:flex;align-self:stretch;height:30px;background:#eeeeee"><span>Hi</span></div>
<div data-main="Chip" style="display:flex;padding:4px;background:#dddddd"><span>c</span></div>
<div data-name="Copy" data-component="Chip" style="align-self:stretch"></div>`,
    );
    const lay = await withLayout(f.file, r.plan.changes);
    const post = pageObjects(simulate(f.file, lay.changes).post, f.file.pageId);
    const sized = (n: string) =>
      Object.values(post)
        .filter((o) => o['name'] === n && o['parentId'] === f.ids.col)
        .map((o) => [Math.round(Number(o['width']) * 1000) / 1000, o['layoutItemHSizing']]);
    expect(sized('Wide')).toEqual([[400, 'fill']]);
    expect(sized('Copy')).toEqual([[400, 'fill']]);
    // the main itself has no width: it hugs its content, as it would in the board
    const [[chipW, chipSizing]] = sized('Chip') as [[number, string]];
    expect(chipSizing).toBe('auto');
    expect(chipW).toBeLessThan(40);
    expect(r.plan.warnings.filter((w) => /import viewport/.test(w))).toEqual([]);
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
    expect(r.plan.landed[0]).toMatch(/grid "Grid", row 1 column 2 · at /);
    expect(r.plan.preconditions[0]!.attrs).toContain('layoutGridCells');
  });

  it('a grid board honours the grid-row / grid-column the imported elements write; cell wins', async () => {
    const f = fixture();
    const el = (name: string, css: string) =>
      `<div data-name="${name}" style="${css};width:40px;height:40px;background:#ff0000"></div>`;
    const r = await importInto(
      f,
      f.ids.grid,
      el('Wide', 'grid-row:2;grid-column:1 / span 2') +
        el('Far', 'grid-row:7;grid-column:2') +
        // row 1 column 1 is A's: the span is kept in the next free cells
        el('Taken', 'grid-row:1;grid-column:1 / span 2') +
        el('Bad', 'grid-row:0'),
    );
    const cellOf = (id: Uuid) =>
      Object.values(
        r.objects[f.ids.grid]!['layoutGridCells'] as Record<string, Record<string, unknown>>,
      ).find((c) => (c['shapes'] as Uuid[]).includes(id));
    expect(cellOf(r.byName('Wide'))).toMatchObject({ row: 2, column: 1, columnSpan: 2 });
    expect(cellOf(r.byName('Far'))).toMatchObject({ row: 7, column: 2 });
    expect(cellOf(r.byName('Taken'))).toMatchObject({ row: 3, column: 1, columnSpan: 2 });
    expect(cellOf(r.byName('Bad'))).toBeDefined();
    const warned = r.plan.warnings.join('\n');
    expect(warned).toMatch(
      /"Taken".*cell row 1 \/ column 1 is taken or crosses another cell; placed with its 1 × 2 span in the next free cells \(row 3, column 1\)/,
    );
    expect(warned).toMatch(/"Bad".*grid-row: 0 is not a grid line/);

    // an explicit cell wins over the element's styles
    const g = fixture();
    const c = await importInto(g, g.ids.grid, el('Cell', 'grid-row:1;grid-column:2'), {
      cell: { row: 2, column: 2 },
    });
    const cells = Object.values(
      c.objects[g.ids.grid]!['layoutGridCells'] as Record<string, Record<string, unknown>>,
    );
    expect(cells.find((x) => (x['shapes'] as Uuid[]).includes(c.byName('Cell')))).toMatchObject({
      row: 2,
      column: 2,
    });
  });

  it('grid placement from a <style> rule: a named area, and rules filling what the inline style leaves', async () => {
    const f = fixture();
    // the grid's area "hero" is row 2 / column 1 (neither import's first free cell)
    const gridCells = (
      f.file.data.pagesIndex[f.file.pageId]!.objects[f.ids.grid] as unknown as Record<
        string,
        unknown
      >
    )['layoutGridCells'] as Record<string, Record<string, unknown>>;
    gridCells['2-1']!['areaName'] = 'hero';
    const r = await importInto(
      f,
      f.ids.grid,
      `<style>.hero{grid-area:hero} .side{grid-column:2}</style>` +
        // inline sets the row only: the rule's column still applies
        `<div class="side" data-name="Side" style="grid-row:2;width:40px;height:40px"></div>` +
        `<div class="hero" data-name="Hero" style="width:40px;height:40px"></div>`,
    );
    const cellOf = (id: Uuid) =>
      Object.values(
        r.objects[f.ids.grid]!['layoutGridCells'] as Record<string, Record<string, unknown>>,
      ).find((c) => (c['shapes'] as Uuid[]).includes(id));
    expect(cellOf(r.byName('Hero'))).toMatchObject({ row: 2, column: 1, areaName: 'hero' });
    expect(cellOf(r.byName('Side'))).toMatchObject({ row: 2, column: 2 });
    expect(r.plan.warnings.join('\n')).not.toMatch(/not a grid line|dropped|placed in the next/);

    // an area the grid lacks: said once, and the next free cell
    const g = fixture();
    const miss = await importInto(
      g,
      g.ids.grid,
      `<style>.x{grid-area:footer}</style><div class="x" data-name="X" style="width:40px;height:40px"></div>`,
    );
    const said = miss.plan.warnings.filter((w) => w.includes('footer'));
    expect(said).toEqual([
      expect.stringMatching(/no grid area "footer".*placed in the next free cell/),
    ]);
  });

  it('a plain board takes the imports on top, in document order', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.plain, box('N1') + box('N2'));
    const shapes = r.objects[f.ids.plain]!['shapes'] as Uuid[];
    expect(shapes).toEqual([f.ids.plainA, r.byName('N1'), r.byName('N2')]);
    expect(r.plan.landed.at(-1)).toMatch(/: on top in "Plain" · at /);
    const back = await importInto(f, f.ids.plain, box('New'), { index: 0 });
    expect((back.objects[f.ids.plain]!['shapes'] as Uuid[])[0]).toBe(back.byName('New'));
  });
});

describe('planMarkupImport into a board without layout: CSS placement', () => {
  const abs = (name: string, css: string) =>
    `<div data-name="${name}" style="${css};width:40px;height:40px;background:#ff0000"></div>`;

  it('position:absolute left/top is relative to the target, and landed says where', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.plain, abs('N', 'position:absolute;left:20px;top:30px'));
    const id = r.byName('N');
    expect(r.objects[id]).toMatchObject({ x: 1520, y: 30, width: 40, height: 40 });
    expect(r.plan.landed).toEqual([`"N" ${id}: on top in "Plain" · at 20,30 40×40`]);
  });

  it('right/bottom and several elements resolve against the target box', async () => {
    const f = fixture();
    const r = await importInto(
      f,
      f.ids.plain,
      abs('BR', 'position:absolute;right:10px;bottom:20px') +
        abs('TL', 'position:absolute;left:0;top:0'),
    );
    expect(r.objects[r.byName('BR')]).toMatchObject({ x: 1750, y: 240 });
    expect(r.objects[r.byName('TL')]).toMatchObject({ x: 1500, y: 0 });
    // the insets anchor them to the board when it is resized (Penpot constraints)
    expect(r.objects[r.byName('BR')]).toMatchObject({
      constraintsH: 'right',
      constraintsV: 'bottom',
    });
    expect(r.objects[r.byName('TL')]!['constraintsH']).toBeUndefined();
  });

  it('left/top without position place the element too (a plain board has no flow), warned', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.plain, abs('M', 'left:50px;top:60px'));
    expect(r.objects[r.byName('M')]).toMatchObject({ x: 1550, y: 60 });
    expect(r.plan.warnings.join('\n')).toMatch(
      /"M": left\/top without position: placed as position:absolute/,
    );
  });

  it('elements without placement still go to the free spot', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.plain, box('Free'));
    // right of A (1500 + 40) + the import gap
    expect(r.objects[r.byName('Free')]).toMatchObject({ x: 1640, y: 0 });
    expect(r.plan.landed[0]).toMatch(/· at 140,0 40×40$/);
  });

  it('landed lines carry parent-relative bounds in flex and grid targets too', async () => {
    const f = fixture();
    const row = await importInto(f, f.ids.row, box('New'));
    expect(row.plan.landed[0]).toMatch(
      /item 3 of 3 of flex row "Row" · at -?\d+(\.\d+)?,-?\d+(\.\d+)? 40×40$/,
    );
    const grid = await importInto(f, f.ids.grid, box('G'));
    expect(grid.plan.landed[0]).toMatch(/row 1 column 2 · at .* 40×40$/);
  });
});

describe('describeLanded', () => {
  it('reports the laid-out bounds once the layout pass ran', async () => {
    const f = fixture();
    const r = await importInto(f, f.ids.row, box('New'));
    const lay = await withLayout(f.file, r.plan.changes);
    const post = simulate(f.file, lay.changes).post;
    const id = r.byName('New');
    expect(describeLanded(post, f.file.pageId, [id], f.ids.row)).toEqual([
      `"New" ${id}: item 3 of 3 of flex row "Row" · at 100,0 40×40`,
    ]);
  });
});

describe('planMarkupImport on the page', () => {
  it('each top-level element is a board of its own, side by side right of the content, on top', async () => {
    const f = fixture();
    const plan = await planMarkupImport({
      file: f.file,
      pageId: f.file.pageId,
      markup: box('N1') + box('N2'),
      build: { autoLoadFonts: false },
    });
    expect(plan.changes.some((c) => 'index' in c)).toBe(false);
    const objects = pageObjects(simulate(f.file, plan.changes).post, f.file.pageId);
    const root = objects[rootIdOf(objects)]!;
    const [n1, n2] = plan.rootIds.map((id) => objects[id]!);
    expect([n1!['name'], n2!['name']]).toEqual(['N1', 'N2']);
    expect((root['shapes'] as Uuid[]).slice(-2)).toEqual([n1!.id, n2!.id]);
    // right of everything on the page (the boards end at x 1800), top-aligned, 100px apart
    expect([n1!['x'], n1!['y'], n2!['x'], n2!['y']]).toEqual([1900, 0, 2040, 0]);
    expect(plan.landed).toEqual([
      `"N1" ${n1!.id}: layer 5 of 6 from the back in the page · at 1900,0 40×40`,
      `"N2" ${n2!.id}: on top in the page · at 2040,0 40×40`,
    ]);
  });

  it('a component hugs its content; width:100% takes its data-viewport, else the 1440 page width', async () => {
    const f = fixture();
    const plan = await planMarkupImport({
      file: f.file,
      pageId: f.file.pageId,
      position: { x: 0, y: 1000 },
      markup: `<div data-main="Set" style="display:flex;gap:8px;padding:8px"><div style="width:30px;height:20px;background:#111"></div><div style="width:30px;height:20px;background:#222"></div></div>
<div data-name="Screen" data-viewport="390" style="width:100%;box-sizing:border-box;display:flex;flex-direction:column;padding:16px"><div style="height:40px;background:#333"></div></div>
<div data-name="Full" style="width:100%;display:flex;height:10px"></div>`,
      build: { autoLoadFonts: false },
    });
    const objects = pageObjects(simulate(f.file, plan.changes).post, f.file.pageId);
    const [set, screen, full] = plan.rootIds.map((id) => objects[id]!);
    expect(set).toMatchObject({ x: 0, y: 1000, width: 84, layoutItemHSizing: 'auto' });
    expect(screen).toMatchObject({ x: 184, y: 1000, width: 390, layoutItemHSizing: 'fix' });
    expect(full).toMatchObject({ x: 674, width: 1440 });
    expect(plan.warnings.filter((w) => /page width/.test(w))).toEqual([
      '"Full": no width of its own: laid out at the default 1440px page width (<body data-viewport="<px>"> sets another); set a width or data-viewport="<px>"',
    ]);
  });

  it('left/top on a top-level element are page coordinates; the others go to the free spot', async () => {
    const f = fixture();
    const plan = await planMarkupImport({
      file: f.file,
      pageId: f.file.pageId,
      markup: `<div data-name="Pinned" style="position:absolute;left:40px;top:2000px;width:50px;height:50px;background:#111"></div>${box('Free')}<div data-name="Static" style="left:10px;top:3000px;width:20px;height:20px;background:#222"></div>`,
      build: { autoLoadFonts: false },
    });
    const objects = pageObjects(simulate(f.file, plan.changes).post, f.file.pageId);
    const at = (n: string) => {
      const s = Object.values(objects).find((o) => o['name'] === n)!;
      return [s['x'], s['y']];
    };
    expect(at('Pinned')).toEqual([40, 2000]);
    expect(at('Static')).toEqual([10, 3000]);
    expect(at('Free')).toEqual([1900, 0]);
  });
});
