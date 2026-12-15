import { describe, expect, it } from 'vitest';
import type { PathShape, Uuid } from '../../penpot.types';
import { layoutItemOfPath, pathSvgBox } from './path-box';

const line = (o: Partial<PathShape> = {}): PathShape =>
  ({
    id: 'line' as Uuid,
    name: 'Line',
    type: 'path',
    content: 'M 20 840 L 100 840',
    selrect: { x: 20, y: 840, width: 80, height: 0.01 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    parentId: 'row' as Uuid,
    frameId: 'row' as Uuid,
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
    ...o,
  }) as PathShape;

describe('pathSvgBox', () => {
  it('outside a layout: pads a straight line on both sides, no margins', () => {
    const b = pathSvgBox(line(), false);
    expect([b.x, b.y, b.width, b.height]).toEqual([20, 824, 80, 32.01]);
    expect(b.margin).toBeUndefined();
  });

  it('in a layout: grows into the margins (the svg box the import stored as margins)', () => {
    const b = pathSvgBox(line({ layoutItemMargin: { m1: 1, m2: 0, m3: 0.99, m4: 0 } }), true);
    expect([b.x, b.y, b.width, b.height]).toEqual([20, 839, 80, 2]);
    expect(b.margin).toEqual({ m1: 0, m2: 0, m3: 0, m4: 0 });
  });

  it('in a layout with no margin to grow into: padded, with negative margins', () => {
    const b = pathSvgBox(line(), true);
    expect([b.y, b.height]).toEqual([824, 32.01]);
    expect(b.margin).toEqual({ m1: -16, m2: 0, m3: -16, m4: 0 });
  });

  it('a vertical line grows across (left / right margins)', () => {
    const b = pathSvgBox(
      line({
        content: 'M 117 820 L 117 860',
        selrect: { x: 117, y: 820, width: 0.01, height: 40 },
        layoutItemMargin: { m1: 0, m2: 0.99, m3: 0, m4: 1 },
      }),
      true,
    );
    expect([b.x, b.y, b.width, b.height]).toEqual([116, 820, 2, 40]);
    expect(b.margin).toEqual({ m1: 0, m2: 0, m3: 0, m4: 0 });
  });

  it('a fill axis keeps its margins (the layout sizes it)', () => {
    const b = pathSvgBox(line({ layoutItemVSizing: 'fill' }), true);
    expect(b.height).toBe(32.01);
    expect(b.margin).toBeUndefined();
  });

  it('a path that is not straight is its selrect', () => {
    const p = line({ selrect: { x: 20, y: 830, width: 80, height: 20 } });
    expect(pathSvgBox(p, true)).toMatchObject({ x: 20, y: 830, width: 80, height: 20 });
    expect(layoutItemOfPath(p)).toBe(p);
  });

  it('layoutItemOfPath: the item its layout styles see (absolute ones untouched)', () => {
    const p = line({ layoutItemMargin: { m1: 1, m2: 0, m3: 0.99, m4: 0 } });
    expect(layoutItemOfPath(p).selrect).toMatchObject({ y: 839, height: 2 });
    expect(layoutItemOfPath(p).layoutItemMargin).toEqual({ m1: 0, m2: 0, m3: 0, m4: 0 });
    const abs = line({ layoutItemAbsolute: true });
    expect(layoutItemOfPath(abs)).toBe(abs);
  });
});
