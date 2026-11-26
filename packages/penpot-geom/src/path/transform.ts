import { applyToPoint } from '../matrix.ts';
import type { Matrix } from '../types.ts';
import type { PathSegment } from './types.ts';

/** Apply an affine matrix to every point and control point (affine maps keep béziers exact). */
export function transformPathContent(segments: readonly PathSegment[], m: Matrix): PathSegment[] {
  return segments.map((s) => {
    switch (s.command) {
      case 'close-path':
        return { command: 'close-path' };
      case 'move-to':
      case 'line-to': {
        const p = applyToPoint(m, s.params);
        return { command: s.command, params: { x: p.x, y: p.y } };
      }
      case 'curve-to': {
        const p = applyToPoint(m, s.params);
        const c1 = applyToPoint(m, { x: s.params.c1x, y: s.params.c1y });
        const c2 = applyToPoint(m, { x: s.params.c2x, y: s.params.c2y });
        return {
          command: 'curve-to',
          params: { x: p.x, y: p.y, c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y },
        };
      }
    }
  });
}

export function translatePathContent(
  segments: readonly PathSegment[],
  dx: number,
  dy: number,
): PathSegment[] {
  return transformPathContent(segments, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
}

/**
 * Round every coordinate to float32. Penpot stores path content as 32-bit
 * floats (`fdata/path-data`, 28-byte segments in `types/path/impl.cljc`), so
 * the content read back is the float32 value of what was written. Computing
 * selrect/points from rounded content makes them agree with the stored path.
 */
export function toFloat32Content(segments: readonly PathSegment[]): PathSegment[] {
  const r = Math.fround;
  return segments.map((s) => {
    switch (s.command) {
      case 'close-path':
        return { command: 'close-path' };
      case 'move-to':
      case 'line-to':
        return { command: s.command, params: { x: r(s.params.x), y: r(s.params.y) } };
      case 'curve-to': {
        const p = s.params;
        return {
          command: 'curve-to',
          params: {
            x: r(p.x),
            y: r(p.y),
            c1x: r(p.c1x),
            c1y: r(p.c1y),
            c2x: r(p.c2x),
            c2y: r(p.c2y),
          },
        };
      }
    }
  });
}
