/**
 * Fill children in a board that hugs them (design feedback: "Grabado" card
 * mirrored). A row hugging its content collapses fill children to their min
 * size (0.01); a padded card that small has a negative inner width, and its
 * own fill children used to be resized to it: a negative size is a flip
 * (`transform` a = -1), so the card's contents came out mirrored.
 *   - `edit set` does what the editor's `update-layout-child` does: a parent
 *     that hugs on the axis a child now fills becomes fixed at its current
 *     size (`fix-parent-sizing`), and fill children of a board that now hugs
 *     become fixed (`fix-child-sizing`);
 *   - the layout pass never sizes anything below its min size, whatever state
 *     the file is in.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient, frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';

type Rec = Record<string, any>;

const flex = (dir: 'row' | 'column', pad: number, extra: Rec = {}): Rec => ({
  layout: 'flex',
  layoutFlexDir: dir,
  layoutGap: { rowGap: 16, columnGap: 16 },
  layoutGapType: 'multiple',
  layoutPadding: { p1: pad, p2: pad, p3: pad, p4: pad },
  layoutPaddingType: 'multiple',
  layoutAlignItems: 'start',
  layoutJustifyContent: 'start',
  layoutWrapType: 'nowrap',
  ...extra,
});

/** "Row" (flex row, hugs its width) holding two padded column "Card"s with a fill-width "Title". */
function scene() {
  const file = makeFile();
  const p = file.pageId;
  const row = frame({
    name: 'Row',
    x: 0,
    y: 0,
    width: 416,
    height: 100,
    ...flex('row', 0),
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'fix',
  });
  const shapes: Rec[] = [row];
  const cards: Uuid[] = [];
  const titles: Uuid[] = [];
  for (const [i, name] of ['Grabado', 'Corte'].entries()) {
    const x = i * 216;
    const card = frame({
      name,
      x,
      y: 0,
      width: 200,
      height: 100,
      parentId: row.id,
      frameId: row.id,
      ...flex('column', 24),
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    const title = rect({
      name: 'Title',
      x: x + 24,
      y: 24,
      width: 152,
      height: 20,
      parentId: card.id,
      frameId: card.id,
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fix',
    });
    shapes.push(card, title);
    cards.push(card.id as Uuid);
    titles.push(title.id as Uuid);
  }
  seed(file, p, shapes as never);
  return { file, p, row: row.id as Uuid, cards, titles };
}

async function write(file: ReturnType<typeof makeFile>, plan: (f: ReplicaFile) => WritePlan) {
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const res = await executeWrite({
    client,
    store,
    fileId: file.id,
    plan: plan(client.server(file.id)),
    journal: null,
    lock: false,
  });
  expect(res.status).toBe('written');
  return { res, o: objectsOf(client.server(file.id), file.pageId) as Record<string, Rec> };
}

const flipped = (s: Rec) => {
  const t = s['transform'] as Rec | undefined;
  return !!t && (t['a'] < 0 || t['d'] < 0);
};
const width = (s: Rec) => (s['selrect'] as Rec)['width'] as number;

describe('fill children in a hugging board', () => {
  it('edit set fill on the cards fixes the hugging row at its size (fix-parent-sizing): nothing mirrored', async () => {
    const s = scene();
    let planned: WritePlan | undefined;
    const { o } = await write(s.file, (f) => {
      planned = planEdit(f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.cards, props: { layoutItemHSizing: 'fill' } }],
      });
      return planned;
    });
    expect(o[s.row]!['layoutItemHSizing']).toBe('fix');
    expect(width(o[s.row]!)).toBeCloseTo(416, 1);
    for (const id of [...s.cards, ...s.titles]) expect(flipped(o[id]!)).toBe(false);
    for (const id of s.cards) expect(width(o[id]!)).toBeCloseTo(200, 1);
    for (const id of s.titles) expect(width(o[id]!)).toBeCloseTo(152, 1);
    expect(planned!.warnings.join('\n')).toMatch(
      /"Row" has children that fill its width: Penpot switches a hugging board to fixed/,
    );
  });

  it('a board set to hug fixes its fill children (fix-child-sizing)', async () => {
    const s = scene();
    const card = s.cards[0]!;
    const { o } = await write(s.file, (f) =>
      planEdit(f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: card, props: { layoutItemHSizing: 'auto' } }],
      }),
    );
    expect(o[s.titles[0]!]!['layoutItemHSizing']).toBe('fix');
    expect(flipped(o[s.titles[0]!]!)).toBe(false);
    expect(width(o[s.titles[0]!]!)).toBeCloseTo(152, 1);
  });

  it('the layout pass never sizes below the min size, even from a hug + fill state written by hand', async () => {
    const s = scene();
    const set = (id: Uuid, attrs: Rec): Change =>
      ({
        type: 'mod-obj',
        pageId: s.p,
        id,
        operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
      }) as Change;
    const { o } = await write(s.file, () => ({
      changes: s.cards.map((id) => set(id, { layoutItemHSizing: 'fill' })),
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    }));
    for (const id of [...s.cards, ...s.titles]) {
      expect(flipped(o[id]!)).toBe(false);
      expect(width(o[id]!)).toBeGreaterThan(0);
    }
  });
});
