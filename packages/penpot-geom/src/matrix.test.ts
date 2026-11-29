import { describe, expect, it } from 'vitest';
import {
  applyToPoint,
  around,
  cleanMatrix,
  determinant,
  identity,
  invert,
  isIdentity,
  matrixEquals,
  multiply,
  rotate,
  scale,
  skew,
  translate,
} from './matrix.ts';

describe('matrix', () => {
  it('multiply applies the right-hand matrix first', () => {
    const m = multiply(translate(10, 0), scale(2));
    expect(applyToPoint(m, { x: 1, y: 1 })).toEqual({ x: 12, y: 2 });
  });

  it('positive rotation turns clockwise on screen (y down)', () => {
    const p = applyToPoint(rotate(90), { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(0, 12);
    expect(p.y).toBeCloseTo(1, 12);
  });

  it('rotates around a centre', () => {
    const p = applyToPoint(rotate(180, { x: 5, y: 5 }), { x: 0, y: 0 });
    expect(p.x).toBeCloseTo(10, 12);
    expect(p.y).toBeCloseTo(10, 12);
  });

  it('scale around a centre keeps the centre', () => {
    expect(applyToPoint(scale(3, 2, { x: 4, y: 4 }), { x: 4, y: 4 })).toEqual({ x: 4, y: 4 });
  });

  it('invert gives the inverse, null when singular', () => {
    const m = multiply(translate(3, -7), rotate(33), scale(2, 0.5), skew(10, 0));
    expect(matrixEquals(multiply(m, invert(m)!), identity(), 1e-12)).toBe(true);
    expect(invert(scale(0, 1))).toBeNull();
  });

  it('around = T(c)·m·T(-c)', () => {
    const c = { x: 3, y: 4 };
    expect(matrixEquals(around(rotate(30), c), rotate(30, c), 1e-12)).toBe(true);
  });

  it('determinant sign reveals a mirror', () => {
    expect(determinant(scale(-1, 1))).toBe(-1);
    expect(determinant(rotate(42))).toBeCloseTo(1, 12);
  });

  it('cleanMatrix snaps float noise', () => {
    const m = cleanMatrix(rotate(90));
    expect(m).toEqual({ a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 });
    expect(isIdentity(cleanMatrix(multiply(rotate(90), rotate(-90))), 0)).toBe(true);
  });
});
