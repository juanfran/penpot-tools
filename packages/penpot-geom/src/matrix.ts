import type { Matrix, Point } from './types.ts';

/**
 * 2D affine matrices in the CSS/SVG convention used by Penpot
 * (`common/src/app/common/geom/matrix.cljc` is the spec):
 *
 *   x' = a·x + c·y + e
 *   y' = b·x + d·y + f
 *
 * `multiply(m1, m2)` is the product m1·m2, so `m2` is applied to the point
 * first. Angles are degrees; a positive angle turns clockwise on screen
 * (y axis points down), like Penpot's `rotate-matrix`.
 */

export const IDENTITY: Readonly<Matrix> = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

export function identity(): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

export function matrix(a: number, b: number, c: number, d: number, e: number, f: number): Matrix {
  return { a, b, c, d, e, f };
}

function mul2(m1: Matrix, m2: Matrix): Matrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

/** Product m1·m2·…·mn: the rightmost matrix is applied first. */
export function multiply(...ms: Matrix[]): Matrix {
  let out = identity();
  for (const m of ms) out = mul2(out, m);
  return out;
}

export function determinant(m: Matrix): number {
  return m.a * m.d - m.b * m.c;
}

/** Inverse, or `null` when the matrix is singular. */
export function invert(m: Matrix): Matrix | null {
  const det = determinant(m);
  if (Math.abs(det) < 1e-12) return null;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

export function translate(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}

/** Scale, optionally around `center`. */
export function scale(sx: number, sy: number = sx, center?: Point): Matrix {
  const m = { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
  return center ? around(m, center) : m;
}

/** Rotation by `deg` degrees (clockwise on screen), optionally around `center`. */
export function rotate(deg: number, center?: Point): Matrix {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const m = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  return center ? around(m, center) : m;
}

/** SVG skewX/skewY combined: `skew(ax, 0)` is `skewX(ax)`. */
export function skew(axDeg: number, ayDeg: number = 0): Matrix {
  return {
    a: 1,
    b: Math.tan((ayDeg * Math.PI) / 180),
    c: Math.tan((axDeg * Math.PI) / 180),
    d: 1,
    e: 0,
    f: 0,
  };
}

/** T(center)·m·T(-center): applies `m` with `center` as the origin. */
export function around(m: Matrix, center: Point): Matrix {
  return multiply(translate(center.x, center.y), m, translate(-center.x, -center.y));
}

export function applyToPoint(m: Matrix, p: Point): Point {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

export function applyToPoints<T extends Point[]>(m: Matrix, ps: T): T {
  return ps.map((p) => applyToPoint(m, p)) as T;
}

/** Linear part only (no translation): use it for vectors. */
export function applyToVector(m: Matrix, v: Point): Point {
  return { x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y };
}

export function matrixEquals(m1: Matrix, m2: Matrix, eps = 1e-6): boolean {
  return (
    Math.abs(m1.a - m2.a) <= eps &&
    Math.abs(m1.b - m2.b) <= eps &&
    Math.abs(m1.c - m2.c) <= eps &&
    Math.abs(m1.d - m2.d) <= eps &&
    Math.abs(m1.e - m2.e) <= eps &&
    Math.abs(m1.f - m2.f) <= eps
  );
}

export function isIdentity(m: Matrix, eps = 1e-9): boolean {
  return matrixEquals(m, IDENTITY, eps);
}

/** True when the matrix only translates. */
export function isTranslation(m: Matrix, eps = 1e-9): boolean {
  return (
    Math.abs(m.a - 1) <= eps &&
    Math.abs(m.b) <= eps &&
    Math.abs(m.c) <= eps &&
    Math.abs(m.d - 1) <= eps
  );
}

/** Snap entries within `eps` of 0, 1 or -1 to that value (removes float noise like 6e-17). */
export function cleanMatrix(m: Matrix, eps = 1e-12): Matrix {
  const snap = (v: number) => {
    if (Math.abs(v) <= eps) return 0;
    if (Math.abs(v - 1) <= eps) return 1;
    if (Math.abs(v + 1) <= eps) return -1;
    return v;
  };
  return { a: snap(m.a), b: snap(m.b), c: snap(m.c), d: snap(m.d), e: snap(m.e), f: snap(m.f) };
}

export function toCssMatrix(m: Matrix): string {
  return `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${m.e}, ${m.f})`;
}
