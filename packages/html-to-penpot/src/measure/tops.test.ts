import { describe, expect, it } from 'vitest';
import { measuringViewportWidth } from '../index';
import type { MeasuredNode } from '../types';
import {
  bodyAttrs,
  bodyViewport,
  packTops,
  ROW_ATTR,
  screenHeight,
  screenHeightIn,
  slotWidth,
  viewportHeightOf,
  viewportsIn,
} from './tops';

const node = (
  index: number,
  parentIndex: number | null,
  rect: [number, number, number, number],
  row = parentIndex === null,
): MeasuredNode =>
  ({
    index,
    parentIndex,
    childIndices: [],
    rect: { x: rect[0], y: rect[1], width: rect[2], height: rect[3] },
    dataAttrs: row ? { [ROW_ATTR]: '' } : {},
  }) as unknown as MeasuredNode;

describe('packTops', () => {
  it('moves each row element and its subtree to its slot of the row', () => {
    // two grid columns 2400 wide, walker origin at (8, 4)
    const nodes = [
      node(0, null, [0, 0, 100.4, 50]),
      node(1, 0, [10, 10, 20, 20]),
      node(2, null, [2400, 6, 390, 800]),
      node(3, 2, [2420, 26, 10, 10]),
      // positioned at page coordinates: untouched (only the origin is added back)
      node(4, null, [-208, 296, 50, 50], false),
    ];
    const out = packTops(nodes, { x: 8, y: 4 }, { x: 1000, y: 50 }, 100);
    expect(out.map((n) => [n.rect.x, n.rect.y])).toEqual([
      [1000, 50],
      [1010, 60],
      [1201, 50],
      [1221, 70],
      [-200, 300],
    ]);
    expect(nodes[0]!.rect.x).toBe(0); // input untouched
  });

  it('a slot is the box in whole px, float noise ignored', () => {
    expect(slotWidth(50.00000000000023)).toBe(50);
    expect(slotWidth(100.4)).toBe(101);
  });
});

describe('data-viewport', () => {
  it('reads the top-level elements only, distinct, in order', () => {
    const html = `<body data-viewport="1440"><style>.x[data-viewport="1"]{}</style><!-- <div data-viewport="2"> --><div data-viewport="390"><div data-viewport="320"></div></div><p>write data-viewport="999" on it</p><img data-viewport="500"><div data-viewport='390'></div><div data-viewport="x"></div><section data-viewport=800></section></body>`;
    expect(viewportsIn(html)).toEqual([390, 500, 800]);
    expect(
      viewportsIn('<div data-viewport="390"></div><br/><div data-viewport="1024"></div>'),
    ).toEqual([390, 1024]);
  });

  it('reads the body: data-viewport, data-name', () => {
    const html = `<body data-viewport="1440" data-name="Home" style="background:#fafafa"><div data-viewport="390"></div></body>`;
    expect(bodyViewport(html)).toBe(1440);
    expect(bodyAttrs(html)).toEqual({ name: 'Home' });
    expect(bodyViewport('<div data-viewport="390"></div>')).toBeUndefined();
    expect(bodyAttrs('<div></div>')).toEqual({});
  });

  it('a screen height: data-viewport="WxH", else from the width', () => {
    expect(viewportHeightOf('1440x900')).toBe(900);
    expect(viewportHeightOf('390 × 700')).toBe(700);
    expect(viewportHeightOf('1440')).toBeUndefined();
    expect([390, 768, 1440].map(screenHeight)).toEqual([844, 1024, 900]);
    expect(screenHeightIn('<body data-viewport="1280x720"><main></main></body>', 1280)).toBe(720);
    expect(screenHeightIn('<div data-viewport="390x600"></div>', 390)).toBe(600);
    expect(screenHeightIn('<main></main>', 390)).toBe(844);
  });
});

describe('measuringViewportWidth', () => {
  it('is the width the import lays out in: maxWidth, a top-level data-viewport, body, else 1440 on a page; 2400 into a board', () => {
    expect(measuringViewportWidth('<main></main>', { topLevel: 'page' })).toBe(1440);
    expect(
      measuringViewportWidth('<body data-viewport="1024"><main></main></body>', {
        topLevel: 'page',
      }),
    ).toBe(1024);
    expect(measuringViewportWidth('<div data-viewport="390"></div>', { topLevel: 'page' })).toBe(
      390,
    );
    expect(
      measuringViewportWidth('<div data-viewport="390"></div>', {
        topLevel: 'page',
        maxWidth: 800,
      }),
    ).toBe(800);
    expect(measuringViewportWidth('<main></main>', { topLevel: 'hug' })).toBe(2400);
  });
});
