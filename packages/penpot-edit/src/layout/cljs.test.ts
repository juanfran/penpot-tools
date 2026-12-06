import { describe, expect, it } from 'vitest';
import { flexOrder, solveFlex, type FlexChild } from './flex.ts';
import { solveFlexCljs } from './flex-cljs.ts';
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
