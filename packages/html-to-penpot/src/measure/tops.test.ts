import { describe, expect, it } from 'vitest';
import type { MeasuredNode } from '../types';
import { bodyViewport, HUG_ATTR, packTops, viewportsIn } from './tops';

const node = (
  index: number,
  parentIndex: number | null,
  rect: [number, number, number, number],
  hug = parentIndex === null,
): MeasuredNode =>
  ({
    index,
    parentIndex,
    childIndices: [],
    rect: { x: rect[0], y: rect[1], width: rect[2], height: rect[3] },
    dataAttrs: hug ? { [HUG_ATTR]: '' } : {},
  }) as unknown as MeasuredNode;

describe('packTops', () => {
  it('moves each in-flow top-level element and its subtree to its slot of the row', () => {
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
});

describe('data-viewport', () => {
  it('reads the values in order, distinct, and the body one', () => {
    const html = `<body data-viewport="1440"><div data-viewport="390"></div><div data-viewport='390'></div><div data-viewport="x"></div></body>`;
    expect(viewportsIn(html)).toEqual([1440, 390]);
    expect(bodyViewport(html)).toBe(1440);
    expect(bodyViewport('<div data-viewport="390"></div>')).toBeUndefined();
  });
});
