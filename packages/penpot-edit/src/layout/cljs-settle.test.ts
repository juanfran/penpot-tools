/**
 * CLJS reflow settles: a fill board's content lays its parent out again
 * (reflow.ts), which must not ping-pong when that content follows the
 * board's own size.
 */
import { describe, expect, it } from 'vitest';
import { PlanBuilder } from '../components/builder.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import type { Shape, Uuid } from '../types.ts';
import { reflowBoards } from './engine.ts';

type Rec = Record<string, unknown>;

const cell = (row: number, column: number, shape: string) => ({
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
const base = {
  layoutPadding: { p1: 5, p2: 5, p3: 5, p4: 5 },
  layoutJustifyContent: 'start',
  layoutAlignItems: 'start',
  layoutAlignContent: 'start',
  layoutJustifyItems: 'start',
};

async function run(f: ReturnType<typeof makeFile>, roots: string[]) {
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

describe('CLJS reflow settles', () => {
  it('a column-wrap fill board whose content grows with it, in a hugging grid row', async () => {
    const f = makeFile();
    const b0 = frame({
      ...base,
      name: 'B0',
      x: 0,
      y: 0,
      width: 93,
      height: 41,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 3 },
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'auto', value: 120 },
      ],
      layoutGridRows: [
        { type: 'auto', value: 50 },
        { type: 'auto', value: 1 },
      ],
    } as never);
    const b3 = frame({
      ...base,
      name: 'B3',
      x: 2,
      y: 2,
      width: 43,
      height: 58,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGap: { rowGap: 2, columnGap: 1 },
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'fixed', value: 60 },
      ],
      layoutGridRows: [
        { type: 'flex', value: 90 },
        { type: 'auto', value: 1 },
      ],
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'auto',
      parentId: b0.id,
      frameId: b0.id,
    } as never);
    const b4 = frame({
      ...base,
      name: 'B4',
      x: 4,
      y: 4,
      width: 138,
      height: 105,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutWrapType: 'wrap',
      layoutGap: { rowGap: 5, columnGap: 5 },
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fill',
      parentId: b3.id,
      frameId: b3.id,
    } as never);
    const r = (name: string, w: number, h: number, hs: string, vs: string) =>
      rect({
        name,
        x: 7,
        y: 7,
        width: w,
        height: h,
        parentId: b4.id,
        frameId: b4.id,
        layoutItemHSizing: hs,
        layoutItemVSizing: vs,
      } as never);
    const r5 = r('r5', 16, 59, 'fix', 'fix');
    const r6 = r('r6', 47, 38, 'fill', 'fill');
    const r7 = r('r7', 42, 51, 'fill', 'fix');
    (b3 as unknown as Rec)['layoutGridCells'] = { a: cell(1, 1, b4.id) };
    (b0 as unknown as Rec)['layoutGridCells'] = { a: cell(2, 1, b3.id) };
    seed(f, f.pageId, [b0, b3, b4, r5, r6, r7]);
    const first = await run(f, [b0.id]);
    expect(first.warnings).toEqual([]);
    const h3 = Number(objectsOf(f, f.pageId)[b3.id]!['height']);
    // The next write moves nothing: the fill shift of the content bounds
    // starts again on each wrap line (Penpot carries it over and grows B3 by
    // 0.02 on every update; docs/penpot-deviations.md).
    const second = await run(f, [b0.id]);
    expect(second.warnings).toEqual([]);
    expect(Number(objectsOf(f, f.pageId)[b3.id]!['height'])).toBe(h3);
  });

  // Every tree settles in one write (no warning), and writes over every
  // shape after that move nothing: the first write already reached the
  // state the next ones keep (no swing, no creep). The seeds past the range
  // are ones that once swung, ran away, or moved on the second write.
  it('random flex / grid trees settle in the first write, and the next writes move nothing', async () => {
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
    ];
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
});
