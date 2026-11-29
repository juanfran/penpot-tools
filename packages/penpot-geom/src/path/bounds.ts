import { makeSelrect, pointsToSelrect } from '../rect.ts';
import type { Point, Selrect } from '../types.ts';
import type { PathSegment } from './types.ts';

export interface PathBoundsOptions {
  /**
   * Penpot ignores curve extrema whose parameter t lies outside (0.01, 0.99)
   * (`curve-extremities` in `common/src/app/common/types/path/helpers.cljc`).
   * That is the default so the selrect equals the one Penpot computes. Pass
   * `exact: true` to take every extremum in (0, 1).
   */
  exact?: boolean;
}

/** Roots of a·t² + b·t + c = 0 (degrading to linear). */
function quadraticRoots(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) < 1e-12) return [];
    return [-c / b];
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];
  const sq = Math.sqrt(disc);
  return [(-b + sq) / (2 * a), (-b - sq) / (2 * a)];
}

/** Values of t where the derivative of the 1D cubic bézier (p0, p1, p2, p3) vanishes. */
function cubicExtremaT(p0: number, p1: number, p2: number, p3: number): number[] {
  // B'(t)/3 = (−p0 + 3p1 − 3p2 + p3)t² + 2(p0 − 2p1 + p2)t + (p1 − p0)
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  return quadraticRoots(a, b, c);
}

function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x,
    y: w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y,
  };
}

/**
 * The points that bound a path: nodes plus curve extrema. Mirrors Penpot's
 * `calculate-extremities` (`types/path/segment.cljc`): a trailing move-to is
 * ignored, a lone move-to counts as a point, close-path adds the subpath start.
 */
export function pathExtremities(
  segments: readonly PathSegment[],
  opts: PathBoundsOptions = {},
): Point[] {
  const lo = opts.exact ? 0 : 0.01;
  const hi = opts.exact ? 1 : 0.99;
  let segs = segments;
  while (segs.length > 0 && segs[segs.length - 1]!.command === 'move-to') segs = segs.slice(0, -1);

  const pts: Point[] = [];
  let from: Point | null = null;
  let start: Point | null = null;
  for (const s of segs) {
    switch (s.command) {
      case 'move-to': {
        const p = { x: s.params.x, y: s.params.y };
        pts.push(p);
        from = p;
        start = p;
        break;
      }
      case 'close-path':
        if (start) pts.push(start);
        from = start;
        break;
      case 'line-to': {
        const p = { x: s.params.x, y: s.params.y };
        if (from) pts.push(from, p);
        from = p;
        break;
      }
      case 'curve-to': {
        const p = { x: s.params.x, y: s.params.y };
        if (from) {
          const c1 = { x: s.params.c1x, y: s.params.c1y };
          const c2 = { x: s.params.c2x, y: s.params.c2y };
          pts.push(from, p);
          const ts = [
            ...cubicExtremaT(from.x, c1.x, c2.x, p.x),
            ...cubicExtremaT(from.y, c1.y, c2.y, p.y),
          ];
          for (const t of ts) if (t > lo && t < hi) pts.push(cubicAt(from, c1, c2, p, t));
        }
        from = p;
        break;
      }
    }
  }
  if (pts.length === 0) {
    // Penpot falls back to the segment end points.
    for (const s of segments)
      if (s.command !== 'close-path') pts.push({ x: s.params.x, y: s.params.y });
  }
  return pts;
}

/** Bounding box of the curve (not of the control points), min size 0.01 like Penpot. */
export function pathSelrect(
  segments: readonly PathSegment[],
  opts: PathBoundsOptions = {},
): Selrect {
  return pointsToSelrect(pathExtremities(segments, opts)) ?? makeSelrect(0, 0, 0.01, 0.01);
}
