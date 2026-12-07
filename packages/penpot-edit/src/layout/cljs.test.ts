import { describe, expect, it } from 'vitest';
import { flexOrder, solveFlex, type FlexChild } from './flex.ts';
import { cljsFlexContentBounds, solveFlexCljs } from './flex-cljs.ts';
import { solveGridCljs } from './grid-cljs.ts';
import { solveGrid, type GridInput } from './grid.ts';
import { containerProps, itemProps, type ContainerProps } from './props.ts';
import type { ShapeRecord } from '../apply/util.ts';

const props = (o: Partial<ContainerProps> = {}): ContainerProps => ({
  kind: 'flex',
  dir: 'row',
  rowGap: 0,
  columnGap: 0,
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  justifyContent: 'start',
  alignItems: 'start',
  alignContent: 'stretch',
  justifyItems: 'start',
  wrap: false,
  ...o,
});
const m0 = { top: 0, right: 0, bottom: 0, left: 0 };
const child = (id: string, w: number, h: number, o: Partial<FlexChild> = {}): FlexChild => ({
  id,
  box: { x: 0, y: 0, width: w, height: h },
  hFill: false,
  vFill: false,
  margin: m0,
  ...o,
});
const byId = (r: { children: Array<{ id: string }> }) =>
  Object.fromEntries(r.children.map((c) => [c.id, c])) as unknown as Record<
    string,
    { x: number; y: number; width: number; height: number }
  >;

describe('solveFlexCljs (the editor with the SVG renderer)', () => {
  const box = { x: 100, y: 100, width: 400, height: 200 };
  const padding = { top: 10, right: 20, bottom: 30, left: 40 };

  it('centres in the padded box and honours align-self start (WASM: whole board, falls back)', () => {
    const p = props({ columnGap: 10, padding, justifyContent: 'center', alignItems: 'center' });
    const children = flexOrder(
      [
        child('A', 50, 40),
        child('B', 60, 80, { hFill: true }),
        child('C', 30, 20, { alignSelf: 'start' }),
      ],
      false,
    );
    const input = { box, props: p, autoW: false, autoH: false, children };
    const c = byId(solveFlexCljs({ ...input, storedPadding: padding }));
    expect(c['C']).toMatchObject({ x: 140, y: 110 });
    expect(c['B']!.x).toBeCloseTo(180, 6);
    expect(c['B']!.width).toBeCloseTo(240, 6);
    expect(c['B']!.y).toBeCloseTo(150, 6);
    expect(c['A']!.x).toBeCloseTo(430, 6);
    expect(c['A']!.y).toBeCloseTo(170, 6);
    // the WASM rules on the same input
    const w = byId(solveFlex(input));
    expect(w['C']).toMatchObject({ x: 130, y: 180 });
  });

  it('align-items stretch aligns nothing: the cross margin start is not added', () => {
    const p = props({ alignItems: 'stretch' });
    const kid = child('a', 40, 20, { margin: { top: 7, right: 0, bottom: 0, left: 5 } });
    const input = { box, props: p, autoW: false, autoH: false, children: [kid] };
    expect(byId(solveFlexCljs({ ...input, storedPadding: m0 }))['a']).toMatchObject({
      x: 105,
      y: 100,
    });
    expect(byId(solveFlex(input))['a']).toMatchObject({ x: 105, y: 107 });
  });

  it('wraps only past the main space by more than 0.5', () => {
    const p = props({ wrap: true, alignContent: 'start' });
    const children = flexOrder([child('b', 50.3, 10), child('a', 50, 10)], false);
    const input = {
      box: { x: 0, y: 0, width: 100, height: 100 },
      props: p,
      autoW: false,
      autoH: false,
      children,
    };
    expect(byId(solveFlexCljs({ ...input, storedPadding: m0 }))['b']).toMatchObject({
      x: 50,
      y: 0,
    });
    expect(byId(solveFlex(input))['b']).toMatchObject({ x: 0, y: 10 });
  });

  it('hugs the bounding box of its children, with the gaps of space-around at both ends', () => {
    const p = props({
      columnGap: 6,
      justifyContent: 'space-around',
      padding: { top: 2, right: 3, bottom: 4, left: 5 },
    });
    const children = [child('a', 40, 20), child('b', 30, 10)];
    const res = solveFlexCljs({
      box: { x: 0, y: 0, width: 10, height: 10 },
      props: p,
      autoW: true,
      autoH: true,
      children,
      storedPadding: p.padding,
    });
    // space-around in a hug: each child gets the gap as a margin before it
    // (6 + 40, 6 + 30: the box spans 6..82), and the hug adds a gap on both
    // ends plus the paddings 5 + 3
    expect(res.width).toBeCloseTo(76 + 12 + 8, 6);
    expect(res.height).toBeCloseTo(26, 6);
  });

  it('a fill grid board counts its content as its min size', () => {
    const p = props({ columnGap: 0 });
    const kids = [
      child('g', 10, 10, { hFill: true, content: { kind: 'grid', width: 120, height: 30 } }),
      child('f', 10, 10, { hFill: true, content: { kind: 'flex', width: 120, height: 30 } }),
    ];
    const res = byId(
      solveFlexCljs({
        box: { x: 0, y: 0, width: 150, height: 50 },
        props: p,
        autoW: false,
        autoH: false,
        children: kids,
        storedPadding: m0,
      }),
    );
    // both grow by equal shares from their min: 120 (grid content) and 0.01
    // (a fill flex board's content only counts in a grid)
    expect(res['g']!.width).toBeCloseTo(120 + 14.995, 6);
    expect(res['f']!.width).toBeCloseTo(0.01 + 14.995, 6);
  });
});

describe('cljsFlexContentBounds', () => {
  const pad = { top: 0, right: 0, bottom: 0, left: 0 };
  type Input = Parameters<typeof cljsFlexContentBounds>[0];
  const laid = (input: Input) =>
    new Map(solveFlexCljs({ ...input, storedPadding: pad }).children.map((c) => [c.id, c]));
  const union = (...bs: Array<{ x: number; y: number; width: number; height: number }>) => {
    const x = Math.min(...bs.map((q) => q.x));
    const y = Math.min(...bs.map((q) => q.y));
    const r = Math.max(...bs.map((q) => q.x + q.width));
    const btm = Math.max(...bs.map((q) => q.y + q.height));
    return { x, y, width: r - x, height: btm - y };
  };

  it("a fill child's shift ends with its wrap line when asked (perLine); Penpot carries it over", () => {
    // row wrap, 100 wide: fill a (90, min 30) on line 1, fixed b (85) on line 2
    const input = {
      box: { x: 0, y: 0, width: 100, height: 40 },
      props: props({ wrap: true }),
      autoW: false,
      autoH: false,
      children: [child('a', 90, 20, { hFill: true, minW: 30 }), child('b', 85, 20)],
    };
    const boxes = new Map([
      ['a', { x: 0, y: 0, width: 90, height: 20 }],
      ['b', { x: 0, y: 20, width: 85, height: 20 }],
    ]);
    // Penpot: b (next line) is shifted back by a's width + min (−120), so
    // the content follows a's width: from −120 to a's min (30)
    expect(cljsFlexContentBounds(input, boxes, pad)!.width).toBeCloseTo(150, 6);
    expect(cljsFlexContentBounds(input, boxes, pad, true)!.width).toBeCloseTo(85, 6);
  });

  // The lines are the layout's own, not read from where the children sit.
  it('a child that starts before the previous one ends stays on its line', () => {
    const pad0 = pad;
    const kids = ['a', 'b', 'c'].map((id) => child(id, 180, 30, { hFill: true, minW: 150 }));
    const input = {
      box: { x: 0, y: 0, width: 560, height: 30 },
      props: props({ wrap: true, columnGap: 10 }),
      autoW: false,
      autoH: false,
      children: kids,
    };
    // one line (3 × 150 + 2 × 10 ≤ 560), the children sitting right to left
    const mirrored = new Map(
      [380, 190, 0].map((x, i) => [kids[i]!.id, { x, y: 0, width: 180, height: 30 }]),
    );
    expect(cljsFlexContentBounds(input, mirrored, pad0, true)).toEqual(
      cljsFlexContentBounds(input, mirrored, pad0),
    );
    // a negative margin pulls b over a: still one line
    const b = child('b', 30, 30, { margin: { ...m0, left: -50 } });
    const over = { ...input, children: [child('a', 100, 30, { hFill: true, minW: 60 }), b] };
    const boxes = laid(over);
    expect(boxes.get('b')!.x).toBeLessThan(boxes.get('a')!.x + boxes.get('a')!.width);
    expect(cljsFlexContentBounds(over, boxes, pad0, true)).toEqual(
      cljsFlexContentBounds(over, boxes, pad0),
    );
  });

  // row-reverse / column-reverse: the same lines (only the order changes)
  for (const dir of ['row-reverse', 'column-reverse'] as const) {
    it(`${dir} wrap: the shift starts again only on a new line`, () => {
      const row = dir === 'row-reverse';
      const fill = row ? { hFill: true, minW: 20 } : { vFill: true, minH: 20 };
      const make = (children: FlexChild[]) => ({
        box: { x: 0, y: 0, width: 100, height: 100 },
        props: props({ dir, wrap: true }),
        autoW: false,
        autoH: false,
        children,
      });
      const a = child('a', 40, 40, fill);
      const b = child('b', 30, 30);
      // one line (20 + 30 ≤ 100): the same as Penpot's
      const one = make([a, b]);
      const oneBoxes = laid(one);
      expect(cljsFlexContentBounds(one, oneBoxes, pad, true)).toEqual(
        cljsFlexContentBounds(one, oneBoxes, pad),
      );
      // c (60) wraps: line 1 as Penpot's, line 2 starts with no shift
      const two = make([a, b, child('c', 60, 60)]);
      const twoBoxes = laid(two);
      const line1 = cljsFlexContentBounds(make([a, b]), twoBoxes, pad)!;
      const line2 = cljsFlexContentBounds(make([child('c', 60, 60)]), twoBoxes, pad)!;
      const got = cljsFlexContentBounds(two, twoBoxes, pad, true)!;
      const want = union(line1, line2);
      for (const k of ['x', 'y', 'width', 'height'] as const)
        expect(got[k]).toBeCloseTo(want[k], 6);
    });
  }
});

describe('solveGridCljs (the editor with the SVG renderer)', () => {
  type In = GridInput & { storedPadding: typeof m0 };
  const grid = (o: Partial<In> = {}): In => ({
    box: { x: 0, y: 0, width: 300, height: 200 },
    props: props({ kind: 'grid', justifyContent: 'start', alignContent: 'start' }),
    autoW: false,
    autoH: false,
    columns: [
      { type: 'auto', value: 1 },
      { type: 'flex', value: 1 },
    ],
    rows: [{ type: 'auto', value: 1 }],
    cells: [
      { row: 1, column: 1, rowSpan: 1, columnSpan: 1, shape: 'a' },
      { row: 1, column: 2, rowSpan: 1, columnSpan: 1, shape: 'b' },
    ],
    children: [
      { ...child('a', 40, 20), margin: { top: 0, right: 10, bottom: 0, left: 5 } },
      child('b', 30, 30),
    ],
    storedPadding: m0,
    ...o,
  });

  it('auto tracks count the child margins (WASM: not)', () => {
    const c = byId(solveGridCljs(grid()));
    expect(c['a']).toMatchObject({ x: 5, y: 0 });
    expect(c['b']!.x).toBeCloseTo(55, 6);
    expect(byId(solveGrid(grid()))['b']!.x).toBeCloseTo(40, 6);
  });

  it('centres vertically with the whole vertical margins, horizontally with half', () => {
    const input = grid({
      props: props({ kind: 'grid', alignItems: 'center', justifyItems: 'center' }),
      columns: [{ type: 'fixed', value: 100 }],
      rows: [{ type: 'fixed', value: 100 }],
      cells: [{ row: 1, column: 1, rowSpan: 1, columnSpan: 1, shape: 'a' }],
      children: [{ ...child('a', 20, 20), margin: { top: 10, right: 0, bottom: 0, left: 10 } }],
    });
    expect(byId(solveGridCljs(input))['a']).toMatchObject({ x: 45, y: 50 });
  });

  it('a hugging grid takes its tracks, gaps and stored paddings', () => {
    const res = solveGridCljs(
      grid({
        autoW: true,
        autoH: true,
        props: props({
          kind: 'grid',
          columnGap: 4,
          padding: { top: 1, right: 2, bottom: 3, left: 4 },
        }),
        storedPadding: { top: 1, right: 2, bottom: 3, left: 4 },
      }),
    );
    // auto 55 (40 + margins) + 4 + flex at its content 30, paddings 4 + 2
    expect(res.width).toBeCloseTo(55 + 4 + 30 + 6, 6);
    expect(res.height).toBeCloseTo(30 + 4, 6);
  });
});

describe('props per renderer', () => {
  const s = {
    type: 'frame',
    layout: 'flex',
    layoutPadding: { p1: 1, p2: 2, p3: 3, p4: 4 },
    layoutPaddingType: 'simple',
    layoutItemMargin: { m1: 5, m2: 6, m3: 7, m4: 8 },
    layoutItemMarginType: 'simple',
  } as unknown as ShapeRecord;

  it('WASM reads p1..p4 / m1..m4 as stored; CLJS a simple one as [top right top right]', () => {
    expect(containerProps(s).padding).toEqual({ top: 1, right: 2, bottom: 3, left: 4 });
    expect(containerProps(s, 'svg').padding).toEqual({ top: 1, right: 2, bottom: 1, left: 2 });
    expect(itemProps(s).margin).toEqual({ top: 5, right: 6, bottom: 7, left: 8 });
    expect(itemProps(s, 'svg').margin).toEqual({ top: 5, right: 6, bottom: 5, left: 6 });
  });

  it('nil justify-content: WASM stretch, CLJS start; nil align-items: WASM start, CLJS none', () => {
    expect(containerProps(s).justifyContent).toBe('stretch');
    expect(containerProps(s, 'svg').justifyContent).toBe('start');
    expect(containerProps(s).alignItems).toBe('start');
    expect(containerProps(s, 'svg').alignItems).toBe('stretch');
  });
});

describe('reflow, CLJS propagation', () => {
  it('new content in a fill flex board lays its grid parent out again (the content is its min there)', async () => {
    const { frame, makeFile, objectsOf, rect, seed } = await import('../testing/fixtures.ts');
    const { reflowBoards } = await import('./engine.ts');
    const { PlanBuilder } = await import('../components/builder.ts');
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
    const cell = (column: number, shape: string) => ({
      id: `${shape}-cell`,
      row: 1,
      column,
      rowSpan: 1,
      columnSpan: 1,
      position: 'manual',
      alignSelf: 'auto',
      justifySelf: 'auto',
      shapes: [shape],
    });
    (g as unknown as Record<string, unknown>)['layoutGridCells'] = {
      a: cell(1, fb.id),
      b: cell(2, c.id),
    };
    seed(f, f.pageId, [g, c, fb, f2, f1]);
    const run = async (roots: string[]) => {
      const res = await reflowBoards(f, f.pageId, roots as never, { renderer: 'svg' });
      const b = new PlanBuilder(f);
      b.emit(...res.changes);
      Object.assign(f, b.scratch);
      return objectsOf(f, f.pageId);
    };
    // content 5 + 40 + 6 + 30 + 5 = 86 over a free space of 80
    let o = await run([g.id]);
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
    o = await run([f1.id]);
    expect(o[fb.id]!['width']).toBeCloseTo(116, 3);
    expect(o[c.id]!['x']).toBeCloseTo(126, 3);
  });
});
