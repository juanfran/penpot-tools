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

function scene() {
  const file = makeFile();
  const g = uuid();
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
  seed(file, file.pageId, [grid, ...[...rects].reverse()]);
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

  it('removing every track is refused', async () => {
    const { file, g } = scene();
    await expect(patch(file, g, 'grid-template-columns:1fr 1fr 1fr 1fr;', '')).rejects.toThrow(
      /grid-template-columns needs at least one track/,
    );
  });
});
