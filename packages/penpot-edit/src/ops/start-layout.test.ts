/** `set {layout}` on a board without that layout: laid out in the same write, in the order it shows. */
import { describe, expect, it } from 'vitest';
import { withLayout } from '../layout/engine.ts';
import { planEdit } from './plan.ts';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, obj, rect, seed } from './test-helpers.ts';
import type { ReplicaFile } from '../types.ts';

type Rec = Record<string, any>;
type At = [x: number, y: number];

/** A 400 × 300 board with 40 × 20 layers at `at`, the first at the back. */
function scene(at: At[], board: Rec = {}) {
  const f = makeFile();
  const card = frame({ name: 'Card', x: 100, y: 100, width: 400, height: 300, ...board });
  const kids = at.map(([x, y], i) =>
    rect({
      name: `K${i}`,
      parentId: card.id,
      frameId: card.id,
      x: 100 + x,
      y: 100 + y,
      width: 40,
      height: 20,
      ...(board['shapeRef'] ? { shapeRef: card.id } : {}),
    }),
  );
  seed(f, f.pageId, [card, ...kids]);
  return { f, card, kids };
}

async function set({ f, card, kids }: ReturnType<typeof scene>, props: Rec) {
  const ops = [{ op: 'set', ids: card.id, props } as never];
  const plan = planEdit(f, { pageId: f.pageId, ops });
  const post = structuredClone(f) as ReplicaFile;
  applyChanges(post, (await withLayout(f, plan.changes)).changes);
  return {
    plan,
    board: obj(post, f.pageId, card.id) as Rec,
    at: kids.map((k) => {
      const s = obj(post, f.pageId, k.id) as Rec;
      return [s['x'] - 100, s['y'] - 100];
    }),
  };
}

const COLUMN: At[] = [
  [20, 10],
  [20, 40],
  [20, 70],
];
const ROW: At[] = [
  [10, 20],
  [60, 20],
  [110, 20],
];

describe('set layout: flex', () => {
  it.each([
    ['a column', COLUMN, 'column', { p1: 10, p2: 20, p3: 10, p4: 20 }],
    ['a row', ROW, 'row', { p1: 20, p2: 10, p3: 20, p4: 10 }],
  ])('%s stays where it is: direction, gap and padding are the ones it has', async (...c) => {
    const [, places, dir, padding] = c;
    for (const list of [places, [...places].reverse(), [places[1]!, places[2]!, places[0]!]]) {
      const r = await set(scene(list), { layout: 'flex' });
      expect(r.at).toEqual(list);
      expect(r.board).toMatchObject({ layoutFlexDir: dir, layoutPadding: padding });
      expect(r.board['layoutGap'][dir === 'row' ? 'columnGap' : 'rowGap']).toBe(10);
    }
  });

  it('the values given win, and the children are laid out by them in the same write', async () => {
    const r = await set(scene(COLUMN), { layout: 'flex', padding: 5, gap: 1 });
    expect(r.board).toMatchObject({
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 1, columnGap: 1 },
      layoutPadding: { p1: 5, p2: 5, p3: 5, p4: 5 },
    });
    expect(r.at).toEqual([
      [5, 5],
      [5, 26],
      [5, 47],
    ]);
  });

  it('a reverse direction keeps the order too', async () => {
    const r = await set(scene(ROW), { layout: 'flex', layoutFlexDir: 'row-reverse' });
    const x = r.at.map((p) => p[0]!);
    expect(x[0]!).toBeLessThan(x[1]!);
    expect(x[1]!).toBeLessThan(x[2]!);
  });

  it("a component copy keeps its main's order", async () => {
    const s = scene(COLUMN, { shapeRef: '88888888-8888-4888-8888-888888888888' });
    const r = await set(s, { layout: 'flex' });
    expect(r.board['shapes']).toEqual(s.kids.map((k) => k.id));
    expect(r.plan.changes.map((c) => c.type)).not.toContain('reorder-children');
  });
});

describe('set layout: grid', () => {
  const cells = (b: Rec) =>
    Object.fromEntries(
      Object.values(b['layoutGridCells'] as Record<string, Rec>)
        .filter((c) => c['shapes'].length)
        .map((c) => [c['shapes'][0], [c['row'], c['column']]]),
    );

  it('no tracks: the rows and columns the children form', async () => {
    const s = scene([
      [60, 40],
      [10, 10],
      [60, 10],
    ]);
    const r = await set(s, { layout: 'grid' });
    expect(r.board).toMatchObject({
      layoutGridColumns: [{ type: 'flex' }, { type: 'flex' }],
      layoutGridRows: [{ type: 'flex' }, { type: 'flex' }],
      layoutGap: { rowGap: 10, columnGap: 10 },
      layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
    });
    expect(cells(r.board)).toEqual({
      [s.kids[0]!.id]: [2, 2],
      [s.kids[1]!.id]: [1, 1],
      [s.kids[2]!.id]: [1, 2],
    });
    expect(r.plan.warnings).toEqual([]);
  });

  it('tracks given: filled in reading order, with rows added to fit', async () => {
    const s = scene([COLUMN[2]!, COLUMN[0]!, COLUMN[1]!]);
    const r = await set(s, { layout: 'grid', gridTemplateColumns: '100px 100px', gap: 10 });
    expect(r.board['layoutGridRows']).toHaveLength(2);
    expect(cells(r.board)).toEqual({
      [s.kids[1]!.id]: [1, 1],
      [s.kids[2]!.id]: [1, 2],
      [s.kids[0]!.id]: [2, 1],
    });
    // placed in this write: the second one is in the second column
    expect(r.at[2]).toEqual([20 + 100 + 10, 10]);
  });

  it('an empty board gets 2 × 2', async () => {
    const r = await set(scene([]), { layout: 'grid' });
    expect(Object.keys(r.board['layoutGridCells'])).toHaveLength(4);
  });
});
