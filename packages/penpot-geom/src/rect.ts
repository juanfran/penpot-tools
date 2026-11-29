import type { Point, Points, Rect, Selrect } from './types.ts';

/**
 * Penpot never stores a zero-size rect: `make-rect` clamps width and height
 * to 0.01 (`common/src/app/common/geom/rect.cljc`). A horizontal line path
 * therefore has a selrect 0.01 high.
 */
export const MIN_SIZE = 0.01;

export function makeSelrect(x: number, y: number, width: number, height: number): Selrect {
  const w = Math.max(width, MIN_SIZE);
  const h = Math.max(height, MIN_SIZE);
  return { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h };
}

export function toSelrect(r: Rect): Selrect {
  return makeSelrect(r.x, r.y, r.width, r.height);
}

/** Corners in Penpot order: top-left, top-right, bottom-right, bottom-left. */
export function rectToPoints(r: Rect): Points {
  const w = Math.max(r.width, MIN_SIZE);
  const h = Math.max(r.height, MIN_SIZE);
  return [
    { x: r.x, y: r.y },
    { x: r.x + w, y: r.y },
    { x: r.x + w, y: r.y + h },
    { x: r.x, y: r.y + h },
  ];
}

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Axis-aligned bounding box of a point list (min size 0.01), or `null` when empty. */
export function pointsToSelrect(points: readonly Point[]): Selrect | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return makeSelrect(minX, minY, maxX - minX, maxY - minY);
}

/** Centre of the bounding box of `points` (Penpot `points->center`). */
export function pointsCenter(points: readonly Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

export function joinRects(rects: readonly Rect[]): Selrect | null {
  return pointsToSelrect(rects.flatMap((r) => rectToPoints(r)));
}
