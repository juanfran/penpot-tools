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
    return { g, objs: await run(file, plan) };
  }

  it('a full grid gets a new row for a new child (next free cell)', async () => {
    const { g, objs } = await add(
      '<div data-name="E" style="width:40px;height:40px;background:#000"></div>',
    );
    const e = Object.values(objs).find((o) => o['name'] === 'E')!;
    expect(cellOf(objs, g, e['id'])).toMatchObject({ row: 2, column: 1 });
    expect(objs[g]!['layoutGridRows']).toHaveLength(2);
  });

  it('grid-row / grid-column on the new element pick its cell (spans merge free cells)', async () => {
    const { g, objs } = await add(
      '<div data-name="Wide" style="grid-row:3;grid-column:2 / span 2;width:40px;height:40px;background:#000"></div>',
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

  it('negative lines count from the last track; a span without a start line is warned', async () => {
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
    expect(plan.warnings.join('\n')).toMatch(
      /"S"?.*grid-column: span 2 has no start line; placed in the next free cell, one cell/,
    );
  });

  it('a new element without placement takes the free cell after the sibling before it', async () => {
    const { g, objs } = await add(
      '<div data-name="N1" style="grid-row:2;grid-column:2;width:40px;height:40px;background:#000"></div><div data-name="N2" style="width:40px;height:40px;background:#000"></div>',
    );
    const id = (n: string) => Object.values(objs).find((o) => o['name'] === n)!['id'];
    expect(cellOf(objs, g, id('N1'))).toMatchObject({ row: 2, column: 2 });
    // not the first free cell (2, 1): the one after N1's
    expect(cellOf(objs, g, id('N2'))).toMatchObject({ row: 2, column: 3 });
  });

  it('a far grid-row is refused at once, with what the grid can grow to', async () => {
    const t0 = Date.now();
    await expect(
      add(
        '<div data-name="Far" style="grid-row:1000000000;grid-column:1;width:40px;height:40px;background:#000"></div>',
      ),
    ).rejects.toThrow(
      /cell row 1000000000 is past what a grid of 1 row\(s\) can grow to \(row 101/,
    );
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('an invalid grid line is refused, not dropped (verifier R3c)', async () => {
    const cases: Array<[string, RegExp]> = [
      ['grid-row:0', /"Bad".*grid-row: 0 is not a grid line/],
      ['grid-row:2.5', /"Bad".*grid-row: 2\.5 is not a grid line/],
      ['grid-column:abc', /"Bad".*grid-column: abc is not a grid line/],
      ['grid-row:-20', /"Bad".*grid-row: -20 is before the first line of a grid of 1 row/],
      ['grid-row:1 / span 0', /"Bad".*grid-row: 1 \/ span 0 is not a grid line/],
      ['grid-area:1 / 0', /"Bad".*grid-column: 0 is not a grid line/],
      // the -end longhands alone (verifier 9369d72)
      ['grid-row-end:0', /"Bad".*grid-row: auto \/ 0 is not a grid line/],
      ['grid-column-end:span 0', /"Bad".*grid-column: auto \/ span 0 is not a grid line/],
      ['grid-row-start:1;grid-row-end:abc', /"Bad".*grid-row: 1 \/ abc is not a grid line/],
      // grid-area names the pair it rebuilt
      ['grid-area:2 / 1 / span 0 / 2', /"Bad".*grid-row: 2 \/ span 0 is not a grid line/],
    ];
    for (const [decl, msg] of cases)
      await expect(
        add(`<div data-name="Bad" style="${decl};width:40px;height:40px;background:#000"></div>`),
        decl,
      ).rejects.toThrow(msg);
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
