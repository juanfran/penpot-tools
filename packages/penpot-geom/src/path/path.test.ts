import { describe, expect, it } from 'vitest';
import captured from '../__fixtures__/penpot-path-parse.json' with { type: 'json' };
import { rotate, translate } from '../matrix.ts';
import { pathExtremities, pathSelrect } from './bounds.ts';
import { arcToCurves, parsePathContent, parsePathData } from './parse.ts';
import { serializePathData } from './serialize.ts';
import { toFloat32Content, transformPathContent, translatePathContent } from './transform.ts';
import type { PathSegment } from './types.ts';

const M = (x: number, y: number): PathSegment => ({ command: 'move-to', params: { x, y } });
const L = (x: number, y: number): PathSegment => ({ command: 'line-to', params: { x, y } });
const Z: PathSegment = { command: 'close-path' };

function maxDiff(a: PathSegment[], b: PathSegment[]): number {
  expect(a.map((s) => s.command)).toEqual(b.map((s) => s.command));
  let m = 0;
  a.forEach((s, i) => {
    if (s.command === 'close-path') return;
    const t = b[i]!.params as Record<string, number>;
    for (const [k, v] of Object.entries(s.params)) m = Math.max(m, Math.abs(v - t[k]!));
  });
  return m;
}

describe('parsePathData', () => {
  it('absolute and relative commands, H/V, implicit line-tos after M', () => {
    expect(parsePathData('M10 10 20 20 h5 v-5 H0 V0 z')).toEqual([
      M(10, 10),
      L(20, 20),
      L(25, 20),
      L(25, 15),
      L(0, 15),
      L(0, 0),
      Z,
    ]);
    expect(parsePathData('m1 1 2 2 l1 0')).toEqual([M(1, 1), L(3, 3), L(4, 3)]);
  });

  it('relative move-to after close-path starts from the subpath start', () => {
    expect(parsePathData('M10 10 l5 0 z m1 1 l1 1')).toEqual([
      M(10, 10),
      L(15, 10),
      Z,
      M(11, 11),
      L(12, 12),
    ]);
  });

  it('compact numbers and exponents', () => {
    expect(parsePathData('M3.5.5l1-1e1.5.5')).toEqual([M(3.5, 0.5), L(4.5, -9.5), L(5, -9)]);
    expect(parsePathData('M1E2,-2e-1')).toEqual([M(100, -0.2)]);
  });

  it('compact arc flags', () => {
    const a = parsePathData('M0 0a5 5 0 105 5');
    const b = parsePathData('M0 0 a 5 5 0 1 0 5 5');
    expect(a).toEqual(b);
  });

  it('S reflects the previous cubic control point, else uses the current point', () => {
    const s = parsePathData('M0 0 C 0 10 10 10 10 0 S 20 -10 20 0');
    expect(s[2]).toEqual({
      command: 'curve-to',
      params: { c1x: 10, c1y: -10, c2x: 20, c2y: -10, x: 20, y: 0 },
    });
    const s2 = parsePathData('M0 0 L 5 5 S 10 10 10 0');
    expect(s2[2]).toMatchObject({ params: { c1x: 5, c1y: 5 } });
  });

  it('Q/T become cubics with control points at 2/3', () => {
    const s = parsePathData('M0 0 Q 30 30 60 0 T 120 0');
    expect(s[1]).toEqual({
      command: 'curve-to',
      params: { c1x: 20, c1y: 20, c2x: 40, c2y: 20, x: 60, y: 0 },
    });
    expect(s[2]!.command).toBe('curve-to');
    const p = (s[2] as Extract<PathSegment, { command: 'curve-to' }>).params;
    expect(p.c1x).toBeCloseTo(80, 12);
    expect(p.c1y).toBeCloseTo(-20, 12);
  });

  it('zero-radius arcs become lines; arcs to the current point are dropped', () => {
    expect(parsePathData('M0 0 A 0 5 0 0 1 10 10')).toEqual([M(0, 0), L(10, 10)]);
    expect(parsePathData('M0 0 A 5 5 0 0 1 0 0')).toEqual([M(0, 0)]);
  });

  it('keeps what parsed before an error and reports it', () => {
    const w: string[] = [];
    expect(parsePathData('M0 0 L10 10 L 5 x', w)).toEqual([M(0, 0), L(10, 10)]);
    expect(w[0]).toMatch(/incomplete arguments/);
    const w2: string[] = [];
    expect(parsePathData('L 1 1', w2)).toEqual([]);
    expect(w2[0]).toMatch(/moveto/);
  });

  it('reads Penpot output (Java float strings)', () => {
    expect(parsePathContent('M10.0,10.0L60.0,-1.0E-5Z')).toEqual([M(10, 10), L(60, -0.00001), Z]);
    expect(parsePathContent('')).toEqual([]);
    expect(parsePathContent(null)).toEqual([]);
  });

  for (const { d, penpot } of captured) {
    it(`matches Penpot's own parse of "${d}"`, () => {
      // Penpot stores float32; compare after the same rounding.
      expect(maxDiff(toFloat32Content(parsePathData(d)), parsePathContent(penpot))).toBeLessThan(
        1e-4,
      );
    });
  }
});

describe('arcToCurves', () => {
  it('a half circle is two quarter curves ending exactly at the endpoint', () => {
    const c = arcToCurves(0, 0, 10, 10, 0, false, true, 20, 0);
    expect(c).toHaveLength(2);
    expect(c[1]!.params).toMatchObject({ x: 20, y: 0 });
    // Quarter point of a clockwise (sweep=1) arc from (0,0) to (20,0) on screen is above: (10,-10).
    expect(c[0]!.params.x).toBeCloseTo(10, 9);
    expect(c[0]!.params.y).toBeCloseTo(-10, 9);
  });

  it('scales up radii that are too small', () => {
    const c = arcToCurves(0, 0, 1, 1, 0, false, true, 20, 0);
    expect(c[0]!.params.y).toBeCloseTo(-10, 9);
  });
});

describe('serializePathData', () => {
  it('emits the compact absolute form Penpot uses', () => {
    expect(serializePathData(parsePathData('m0 0 l10 10 c 1 2 3 4 5 6 z'))).toBe(
      'M0,0L10,10C11,12,13,14,15,16Z',
    );
  });

  it('round-trips through the parser', () => {
    const segs = parsePathData('M10 10 h 50 v 20 a 10 10 0 0 1 -10 10 Q 20 60 10 40 T 5 20 z');
    expect(parsePathData(serializePathData(segs))).toEqual(segs);
  });

  it('optional precision and no negative zero', () => {
    expect(serializePathData([M(1 / 3, -0)], { precision: 3 })).toBe('M0.333,0');
  });
});

describe('transform', () => {
  it('applies matrices to points and handles', () => {
    const segs = parsePathData('M0 0 C 10 0 10 10 0 10');
    const r = transformPathContent(segs, translate(5, 1));
    expect(r[1]).toEqual({
      command: 'curve-to',
      params: { c1x: 15, c1y: 1, c2x: 15, c2y: 11, x: 5, y: 11 },
    });
    expect(translatePathContent(segs, 5, 1)).toEqual(r);
    const back = transformPathContent(transformPathContent(segs, rotate(33)), rotate(-33));
    expect(maxDiff(back, segs)).toBeLessThan(1e-12);
  });
});

describe('bounds', () => {
  it('uses the curve extrema, not the control points', () => {
    // Control points reach y = -40, the curve only reaches -30.
    const r = pathSelrect(parsePathData('M 100 0 C 120 -40 180 -40 200 0'));
    expect(r.y).toBeCloseTo(-30, 9);
    expect(r.x).toBe(100);
    expect(r.x2).toBe(200);
  });

  it('a straight line gets the 0.01 minimum height', () => {
    expect(pathSelrect([M(0, 5), L(100, 5)])).toMatchObject({
      x: 0,
      y: 5,
      width: 100,
      height: 0.01,
    });
  });

  it('ignores a trailing move-to and counts close-path', () => {
    const pts = pathExtremities([M(0, 0), L(10, 0), Z, M(500, 500)]);
    expect(pts.some((p) => p.x === 500)).toBe(false);
  });

  it('exact mode includes extrema next to the endpoints', () => {
    // Extremum at t≈0.005: Penpot's (0.01, 0.99) window skips it.
    const segs = parsePathData('M0 0 C -1 0 100 0 100 0');
    expect(pathSelrect(segs, { exact: true }).x).toBeLessThan(0);
    expect(pathSelrect(segs).x).toBe(0);
  });
});
