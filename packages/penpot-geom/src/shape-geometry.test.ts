import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/penpot-real-geometry.json' with { type: 'json' };
import { applyToPoint, matrixEquals, multiply, rotate, scale } from './matrix.ts';
import {
  computeShapeGeometry,
  decomposeShapeGeometry,
  flipShape,
  geometryFromMatrix,
  geometryFromPoints,
  groupGeometry,
  moveShape,
  moveShapeTo,
  pathGeometry,
  resizeShape,
  rotateShape,
  setShapeRotation,
  transformShape,
  type StoredGeometry,
} from './shape-geometry.ts';
import { parsePathContent } from './path/parse.ts';
import type { Point } from './types.ts';

function expectPointsClose(a: readonly Point[], b: readonly Point[], eps = 1e-6) {
  expect(a.length).toBe(b.length);
  a.forEach((p, i) => {
    expect(Math.abs(p.x - b[i]!.x)).toBeLessThanOrEqual(eps);
    expect(Math.abs(p.y - b[i]!.y)).toBeLessThanOrEqual(eps);
  });
}

describe('computeShapeGeometry', () => {
  it('unrotated: identity transform, points = selrect corners tl,tr,br,bl', () => {
    const g = computeShapeGeometry({ x: 10, y: 20, width: 100, height: 50 });
    expect(g.selrect).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      x1: 10,
      y1: 20,
      x2: 110,
      y2: 70,
    });
    expect(g.points).toEqual([
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ]);
    expect(g.transform).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(g.rotation).toBe(0);
  });

  it('rotation: selrect stays the unrotated box, points turn clockwise around its centre', () => {
    const g = computeShapeGeometry({ x: 0, y: 0, width: 100, height: 50, rotation: 90 });
    expect(g.selrect).toMatchObject({ x: 0, y: 0, width: 100, height: 50 });
    expect(g.transform).toEqual({ a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 });
    // Centre (50,25); top-left (-50,-25) turns to (25,-50).
    expectPointsClose(g.points, [
      { x: 75, y: -25 },
      { x: 75, y: 75 },
      { x: 25, y: 75 },
      { x: 25, y: -25 },
    ]);
  });

  it('negative rotations are stored in [0, 360)', () => {
    expect(computeShapeGeometry({ x: 0, y: 0, width: 1, height: 1, rotation: -45 }).rotation).toBe(
      315,
    );
    expect(computeShapeGeometry({ x: 0, y: 0, width: 1, height: 1, rotation: 720 }).rotation).toBe(
      0,
    );
  });

  it('flipX: transform = diag(-1, 1), points[0] is the original top-left mirrored', () => {
    const g = computeShapeGeometry({ x: 0, y: 0, width: 100, height: 50, flipX: true });
    expect(g.transform).toEqual({ a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(g.points[0]).toEqual({ x: 100, y: 0 });
    expect(g.points[1]).toEqual({ x: 0, y: 0 });
  });

  it('transform = R(rotation)·diag(fx, fy)', () => {
    const g = computeShapeGeometry({
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      rotation: 30,
      flipY: true,
    });
    expect(matrixEquals(g.transform, multiply(rotate(30), scale(1, -1)), 1e-12)).toBe(true);
  });

  it('clamps zero sizes to 0.01 like Penpot', () => {
    const g = computeShapeGeometry({ x: 0, y: 0, width: 0, height: 10 });
    expect(g.width).toBe(0.01);
    expect(g.selrect.x2).toBe(0.01);
  });
});

describe('real Penpot data (fixture)', () => {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(a));
  for (const [i, s] of [...fixture.rotated, ...fixture.plain].entries()) {
    it(`reproduces stored geometry #${i} (${s.type}, rotation ${s.rotation ?? 0}) from box + rotation`, () => {
      const shape = s as unknown as StoredGeometry & { rotation: number };
      const d = decomposeShapeGeometry(shape);
      const g = computeShapeGeometry(d);
      for (const k of ['x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2'] as const) {
        expect(close(g.selrect[k], (shape.selrect as unknown as Record<string, number>)[k]!)).toBe(
          true,
        );
      }
      expectPointsClose(g.points, shape.points!, 1e-3);
      expect(matrixEquals(g.transform, shape.transform!, 1e-6)).toBe(true);
      expect(matrixEquals(g.transformInverse, shape.transformInverse!, 1e-6)).toBe(true);
    });
  }

  it('reads an imported 180° rect stored with a mirrored transform and no flip flags', () => {
    const s = fixture.rotated.find((r) => r.rotation === 180)!;
    const d = decomposeShapeGeometry(s as unknown as StoredGeometry);
    // diag(-1, 1) = R(180)·diag(1, -1): the stored rotation picks flipY.
    expect(d).toMatchObject({ rotation: 180, flipX: false, flipY: true, skewed: false });
  });

  for (const [i, p] of fixture.paths.entries()) {
    it(`path #${i}: selrect from content equals Penpot's`, () => {
      const g = pathGeometry(p.content);
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(g.selrect[k] - p.selrect[k])).toBeLessThan(1e-3);
      }
      expectPointsClose(g.points, p.points, 1e-3);
    });
  }

  for (const [i, b] of fixture.bools.entries()) {
    it(`bool #${i}: selrect from its stored content equals Penpot's`, () => {
      const g = pathGeometry(b.content);
      for (const k of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(g.selrect[k] - b.selrect[k])).toBeLessThan(1e-3);
      }
    });
  }
});

describe('decompose ⇄ compose', () => {
  const cases = [0, 30, 90, 180, 270, 315, 151.5].flatMap((rotation) =>
    [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ].map(([flipX, flipY]) => ({ rotation, flipX: flipX!, flipY: flipY! })),
  );
  for (const c of cases) {
    it(`round-trips rotation ${c.rotation} flipX=${c.flipX} flipY=${c.flipY}`, () => {
      const g = computeShapeGeometry({ x: 5, y: 7, width: 40, height: 20, ...c });
      const d = decomposeShapeGeometry(g);
      expect(d.rotation).toBeCloseTo(c.rotation, 9);
      expect([d.flipX, d.flipY]).toEqual([c.flipX, c.flipY]);
      expect(d.skewed).toBe(false);
    });
  }
});

describe('geometryFromPoints / geometryFromMatrix', () => {
  it('recovers rotation from rotated corners', () => {
    const g0 = computeShapeGeometry({ x: 10, y: 10, width: 80, height: 30, rotation: 30 });
    const g = geometryFromPoints(g0.points);
    expect(g.rotation).toBeCloseTo(30, 9);
    expect(matrixEquals(g.transform, g0.transform, 1e-12)).toBe(true);
    expect(g.selrect.width).toBeCloseTo(80, 9);
  });

  it('a mirroring matrix gives a flip', () => {
    const g = geometryFromMatrix({ x: 0, y: 0, width: 10, height: 10 }, scale(-1, 1));
    expect(g.flipX).toBe(true);
    expect(g.selrect).toMatchObject({ x: -10, y: 0, width: 10, height: 10 });
  });

  it('keeps skew in the transform and flags nothing as rotation', () => {
    const g = geometryFromPoints([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 15, y: 10 },
      { x: 5, y: 10 },
    ]);
    expect(decomposeShapeGeometry(g).skewed).toBe(true);
  });
});

describe('groupGeometry', () => {
  it('is the bounding box of the children points', () => {
    const a = computeShapeGeometry({ x: 0, y: 0, width: 10, height: 10, rotation: 45 });
    const b = computeShapeGeometry({ x: 20, y: 20, width: 5, height: 5 });
    const g = groupGeometry([a, b]);
    expect(g.selrect.x).toBeCloseTo(5 - Math.SQRT2 * 5, 9);
    expect(g.selrect.x2).toBe(25);
    expect(g.rotation).toBe(0);
  });
});

describe('edits', () => {
  const rect = computeShapeGeometry({ x: 0, y: 0, width: 100, height: 40, rotation: 30 });

  it('moveShape translates selrect, points and x/y, keeping transform', () => {
    const p = moveShape({ ...rect, type: 'rect' }, 10, -5);
    expect(p.selrect).toMatchObject({ x: 10, y: -5, width: 100, height: 40 });
    expect(p).toMatchObject({ x: 10, y: -5, width: 100, height: 40 });
    expect(p.transform).toBeUndefined();
    expect(p.points[0].x).toBeCloseTo(rect.points[0].x + 10, 12);
  });

  it('moveShapeTo positions the selrect', () => {
    expect(moveShapeTo({ ...rect, type: 'rect' }, 300, 200).selrect).toMatchObject({
      x: 300,
      y: 200,
    });
  });

  it('moving a path moves its content and leaves x/y unset', () => {
    const content = 'M0,0L10,0L10,10Z';
    const p = moveShape({ type: 'path', ...pathGeometry(content), content }, 5, 5);
    expect(p.content).toBe('M5,5L15,5L15,15Z');
    expect(p.x).toBeUndefined();
  });

  it('a path left where it was keeps its content (no `640.0` → `640` rewrite)', () => {
    const content = 'M640.0,136.5L642.0,141.5L647.0,141.5Z';
    const shape = { type: 'path', ...pathGeometry(content), content };
    expect(moveShape(shape, 0, 0).content).toBeUndefined();
    expect(resizeShape(shape, shape.selrect.width, shape.selrect.height).content).toBeUndefined();
    expect(moveShape(shape, 1, 0).content).toBe('M641,136.5L643,141.5L648,141.5Z');
  });

  it('resizeShape keeps rotation and points[0]', () => {
    const p = resizeShape({ ...rect, type: 'rect' }, 200, 10);
    expect(p.width).toBe(200);
    expect(p.height).toBe(10);
    expectPointsClose([p.points[0]], [rect.points[0]], 1e-9);
    const d = decomposeShapeGeometry({ ...rect, ...p });
    expect(d.rotation).toBeCloseTo(30, 9);
  });

  it('resizeShape with anchor centre keeps the centre', () => {
    const p = resizeShape({ ...rect, type: 'rect' }, 50, 20, { anchor: 'center' });
    expect(p.selrect.x + p.selrect.width / 2).toBeCloseTo(50, 9);
    expect(p.selrect.y + p.selrect.height / 2).toBeCloseTo(20, 9);
  });

  it('resizing a path scales its content in the rotated frame', () => {
    const content = 'M0,0L100,0L100,40L0,40Z';
    const shape = { type: 'path', ...pathGeometry(content), content };
    const p = resizeShape(shape, 50, 40);
    expect(p.content).toBe('M0,0L50,0L50,40L0,40Z');
  });

  it('rotateShape adds to the rotation and turns points', () => {
    const p = rotateShape({ ...rect, type: 'rect' }, 15);
    expect(p.rotation).toBe(45);
    const expected = computeShapeGeometry({ x: 0, y: 0, width: 100, height: 40, rotation: 45 });
    expectPointsClose(p.points, expected.points, 1e-9);
    expect(matrixEquals(p.transform!, expected.transform, 1e-12)).toBe(true);
    expect(p.selrect).toMatchObject({ width: 100, height: 40 });
  });

  it('setShapeRotation sets an absolute angle', () => {
    expect(setShapeRotation({ ...rect, type: 'rect' }, 0).transform).toEqual({
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: 0,
      f: 0,
    });
  });

  it('flipShape negates the rotation (odd number of flipped axes)', () => {
    const p = flipShape({ ...rect, type: 'rect' }, 'x');
    expect(p.flipX).toBe(true);
    expect(p.rotation).toBeCloseTo(330, 9);
    const expected = computeShapeGeometry({
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      rotation: 330,
      flipX: true,
    });
    expectPointsClose(p.points, expected.points, 1e-9);
    expect(matrixEquals(p.transform!, expected.transform, 1e-12)).toBe(true);
  });

  it('flipping both axes is a 180° turn and keeps the rotation sign', () => {
    const p1 = flipShape({ ...rect, type: 'rect' }, 'x');
    const p2 = flipShape({ ...rect, ...p1, type: 'rect' }, 'y');
    expect(p2.flipX && p2.flipY).toBe(true);
    expect(p2.rotation).toBeCloseTo(30, 9);
  });

  it('transformShape with a rotation about the origin moves the centre', () => {
    const sq = computeShapeGeometry({ x: 10, y: 0, width: 10, height: 10 });
    const p = transformShape({ ...sq, type: 'rect' }, rotate(90));
    const c = applyToPoint(rotate(90), { x: 15, y: 5 });
    expect(p.selrect.x + 5).toBeCloseTo(c.x, 9);
    expect(p.selrect.y + 5).toBeCloseTo(c.y, 9);
    expect(p.rotation).toBeCloseTo(90, 9);
  });

  it('transformShape on a path transforms content', () => {
    const content = [
      { command: 'move-to' as const, params: { x: 0, y: 0 } },
      { command: 'line-to' as const, params: { x: 10, y: 0 } },
    ];
    const shape = { type: 'path', ...pathGeometry(content), content };
    const p = transformShape(shape, scale(2, 2));
    expect(parsePathContent(p.content as typeof content)[1]).toEqual({
      command: 'line-to',
      params: { x: 20, y: 0 },
    });
  });
});
