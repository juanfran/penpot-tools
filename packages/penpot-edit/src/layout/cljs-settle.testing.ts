/** Shared by the cljs-settle tests; the random trees are split over files that run in parallel. */
import { expect, it } from 'vitest';
import { PlanBuilder } from '../components/builder.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import type { Shape, Uuid } from '../types.ts';
import { reflowBoards } from './engine.ts';

type Rec = Record<string, unknown>;

export const cell = (row: number, column: number, shape: string) => ({
  id: `${shape}-c`,
  row,
  column,
  rowSpan: 1,
  columnSpan: 1,
  position: 'manual',
  alignSelf: 'auto',
  justifySelf: 'auto',
  shapes: [shape],
});
export const base = {
  layoutPadding: { p1: 5, p2: 5, p3: 5, p4: 5 },
  layoutJustifyContent: 'start',
  layoutAlignItems: 'start',
  layoutAlignContent: 'start',
  layoutJustifyItems: 'start',
};

export async function run(f: ReturnType<typeof makeFile>, roots: string[]) {
  const res = await reflowBoards(f, f.pageId, roots as Uuid[], { renderer: 'svg' });
  const b = new PlanBuilder(f);
  b.emit(...res.changes);
  Object.assign(f, b.scratch);
  return res;
}

/** A random tree of flex / grid boards and rects (the same for one seed). */
function randomTree(seedValue: number) {
  let s = seedValue;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]!;
  const build = () => {
    const f = makeFile();
    const shapes: Shape[] = [];
    const mk = (parent: Shape | null, depth: number): Shape => {
      const kind = pick(['flex', 'grid']);
      const o: Rec = {
        ...base,
        name: `B${shapes.length}`,
        x: 2 * depth,
        y: 2 * depth,
        width: 40 + Math.floor(rnd() * 200),
        height: 30 + Math.floor(rnd() * 150),
        layout: kind,
        layoutGap: { rowGap: Math.floor(rnd() * 10), columnGap: Math.floor(rnd() * 10) },
        layoutItemHSizing: parent ? pick(['fill', 'fix', 'auto']) : 'fix',
        layoutItemVSizing: parent ? pick(['fill', 'fix', 'auto']) : 'fix',
        ...(parent ? { parentId: parent.id, frameId: parent.id } : {}),
      };
      if (kind === 'flex')
        Object.assign(o, {
          layoutFlexDir: pick(['row', 'column']),
          layoutWrapType: pick(['wrap', 'nowrap']),
        });
      else
        Object.assign(o, {
          layoutGridDir: 'row',
          layoutGridColumns: [
            { type: 'flex', value: 1 },
            { type: pick(['fixed', 'auto', 'flex']), value: pick([1, 60, 120]) },
          ],
          layoutGridRows: [
            { type: pick(['fixed', 'auto', 'flex']), value: pick([1, 50, 90]) },
            { type: 'auto', value: 1 },
          ],
        });
      const b = frame(o as never);
      shapes.push(b);
      const kids: Shape[] = [];
      for (let i = 0, n = 1 + Math.floor(rnd() * 3); i < n; i++) {
        if (depth < 3 && rnd() < 0.5) kids.push(mk(b, depth + 1));
        else {
          const k = rect({
            name: `r${shapes.length}`,
            x: 3,
            y: 3,
            width: 10 + Math.floor(rnd() * 90),
            height: 10 + Math.floor(rnd() * 50),
            parentId: b.id,
            frameId: b.id,
            layoutItemHSizing: pick(['fix', 'fill']),
            layoutItemVSizing: pick(['fix', 'fill']),
          } as never);
          shapes.push(k);
          kids.push(k);
        }
      }
      if (kind === 'grid')
        (b as unknown as Rec)['layoutGridCells'] = Object.fromEntries(
          kids.map((k, i) => [`c${i}`, cell(1 + Math.floor(i / 2), 1 + (i % 2), k.id)]),
        );
      return b;
    };
    const root = mk(null, 0);
    seed(f, f.pageId, shapes);
    return { f, root, shapes };
  };
  return build();
}

const PARTS = 4;

// Every tree settles in one write (no warning), and writes over every
// shape after that move nothing: the first write already reached the
// state the next ones keep (no swing, no creep). The seeds past the range
// are ones that once swung, ran away, or moved on the second write.
export function randomTreesSettle(part: number) {
  it(`random flex / grid trees settle in the first write, and the next writes move nothing (${part + 1} of ${PARTS})`, async () => {
    const geo = (f: ReturnType<typeof makeFile>, shapes: Shape[]) => {
      const o = objectsOf(f, f.pageId);
      return shapes.flatMap((x) => ['x', 'y', 'width', 'height'].map((k) => Number(o[x.id]![k])));
    };
    // Within 0.01 (one min size): the hug of a board around a fill child
    // takes the child's min plus 0.01 (Penpot's rule), which a few trees
    // (4774, 14001 of 20000) only reach on the second write, once.
    const moved = (a: number[], b: number[]) => a.some((v, k) => Math.abs(v - b[k]!) > 0.01 + 1e-6);
    const extra = [2895, 5972, 7307, 11388, 12161, 12791];
    const seeds = [
      ...Array.from({ length: Number(process.env['SETTLE_SEEDS'] ?? 5000) }, (_, i) => i + 1),
      ...extra,
    ].filter((_, k) => k % PARTS === part);
    const unsettled: number[] = [];
    const moving: number[] = [];
    for (const i of seeds) {
      const { f, root, shapes } = randomTree(i * 7919);
      const all = shapes.map((x) => x.id);
      const warnings = [...(await run(f, [root.id])).warnings];
      const g1 = geo(f, shapes);
      warnings.push(...(await run(f, all)).warnings);
      const g2 = geo(f, shapes);
      warnings.push(...(await run(f, all)).warnings);
      const g3 = geo(f, shapes);
      if (warnings.length) unsettled.push(i);
      if (moved(g1, g2) || moved(g2, g3)) moving.push(i);
    }
    expect(unsettled).toEqual([]);
    expect(moving).toEqual([]);
  }, 120_000);
}
