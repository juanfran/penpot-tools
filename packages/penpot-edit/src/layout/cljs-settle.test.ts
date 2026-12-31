/**
 * CLJS reflow settles: a fill board's content lays its parent out again
 * (reflow.ts), which must not ping-pong when that content follows the
 * board's own size.
 */
import { describe, expect, it } from 'vitest';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import { base, cell, run } from './cljs-settle.testing.ts';

type Rec = Record<string, unknown>;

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
});

describe('reflow, CLJS propagation', () => {
  it('new content in a fill flex board lays its grid parent out again (the content is its min there)', async () => {
    const f = makeFile();
    const g = frame({
      name: 'G',
      x: 0,
      y: 0,
      width: 240,
      height: 120,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 10 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'fixed', value: 150 },
      ],
      layoutGridRows: [{ type: 'fixed', value: 90 }],
      layoutJustifyContent: 'start',
      layoutAlignContent: 'start',
      layoutJustifyItems: 'start',
      layoutAlignItems: 'start',
    });
    const fb = frame({
      name: 'F',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      parentId: g.id,
      frameId: g.id,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 6 },
      layoutPadding: { p1: 5, p2: 5, p3: 5, p4: 5 },
      layoutJustifyContent: 'start',
      layoutAlignItems: 'start',
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fill',
    });
    const kid = (name: string, parent: string, w: number, h: number) =>
      rect({ name, x: 3, y: 3, width: w, height: h, parentId: parent, frameId: parent } as never);
    const f1 = kid('f1', fb.id, 40, 20);
    const f2 = kid('f2', fb.id, 30, 30);
    const c = kid('c', g.id, 30, 30);
    (g as unknown as Record<string, unknown>)['layoutGridCells'] = {
      a: cell(1, 1, fb.id),
      b: cell(1, 2, c.id),
    };
    seed(f, f.pageId, [g, c, fb, f2, f1]);
    // content 5 + 40 + 6 + 30 + 5 = 86 over a free space of 80
    await run(f, [g.id]);
    let o = objectsOf(f, f.pageId);
    expect(o[fb.id]!['width']).toBeCloseTo(86, 3);
    expect(o[c.id]!['x']).toBeCloseTo(96, 3);
    // f1 grows (its board F is dirty, as after an edit): the track and c follow F's content
    const s1 = o[f1.id]!;
    const x = Number(s1['x']);
    const y = Number(s1['y']);
    Object.assign(s1, {
      width: 70,
      selrect: { x, y, width: 70, height: 20, x1: x, y1: y, x2: x + 70, y2: y + 20 },
      points: [
        { x, y },
        { x: x + 70, y },
        { x: x + 70, y: y + 20 },
        { x, y: y + 20 },
      ],
    });
    await run(f, [f1.id]);
    o = objectsOf(f, f.pageId);
    expect(o[fb.id]!['width']).toBeCloseTo(116, 3);
    expect(o[c.id]!['x']).toBeCloseTo(126, 3);
  });
});
