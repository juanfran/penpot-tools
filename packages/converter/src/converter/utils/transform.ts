import type { GeomMatrix } from '../../penpot.types';

const EPSILON = 1e-4;

/**
 * Formats a number rounded to 4 decimal places, stripping trailing zeros.
 * Negative zero is normalized to zero.
 */
function fmt(n: number): string {
  const rounded = parseFloat(n.toFixed(4));
  // Normalize -0 to 0
  return (rounded === 0 ? 0 : rounded).toString();
}

/**
 * Converts a GeomMatrix to a CSS `matrix(a, b, c, d, e, f)` string.
 * Each component is rounded to 4 decimal places with trailing zeros stripped.
 */
export function matrixToCss(m: GeomMatrix): string {
  return `matrix(${fmt(m.a)}, ${fmt(m.b)}, ${fmt(m.c)}, ${fmt(m.d)}, ${fmt(m.e)}, ${fmt(m.f)})`;
}

/**
 * Returns `true` when `m` is the identity matrix within an epsilon of 1e-4.
 */
export function isIdentityMatrix(m: GeomMatrix): boolean {
  return (
    Math.abs(m.a - 1) < EPSILON &&
    Math.abs(m.b) < EPSILON &&
    Math.abs(m.c) < EPSILON &&
    Math.abs(m.d - 1) < EPSILON &&
    Math.abs(m.e) < EPSILON &&
    Math.abs(m.f) < EPSILON
  );
}

export const IDENTITY_MATRIX: GeomMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** `m1 · m2`: apply `m2` first, then `m1` (same convention as CSS / Penpot). */
export function multiplyMatrix(m1: GeomMatrix, m2: GeomMatrix): GeomMatrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

/** Inverse of an affine matrix; identity when it is singular. */
export function invertMatrix(m: GeomMatrix): GeomMatrix {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return { ...IDENTITY_MATRIX };
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

export function applyMatrix(m: GeomMatrix, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}
