/**
 * The flex parameters Penpot derives from where shapes already are when it
 * wraps them in a new flex board ("add flex layout" on a selection:
 * `create-layout-from-selection` → `get-layout-initializer` with
 * `calculate-params?`). Spec: `common/geom/shapes/flex_layout/params.cljc`
 * (read, re-implemented):
 *
 * - direction: the sum of the vectors from the first shape's centre to
 *   every other centre (shapes front to back, as `sort-z-index` hands them
 *   over; checked with the editor), snapped to the nearest of
 *   0° row, 90° column-reverse, 180° row-reverse, 270° column (y down,
 *   angles counter-clockwise);
 * - gap along that direction: (extent − sum of sizes) / (n − 1), ≥ 0;
 * - padding: top / left offset of the shapes from the board, mirrored to
 *   bottom / right.
 */
import type { Uuid } from '../types.ts';

export interface ParamShape {
  id: Uuid;
  selrect: { x: number; y: number; width: number; height: number };
  hidden?: boolean;
}

export interface FlexParams {
  layoutFlexDir: 'row' | 'row-reverse' | 'column' | 'column-reverse';
  layoutGap: { rowGap: number; columnGap: number };
  layoutPadding?: { p1: number; p2: number; p3: number; p4: number };
}

/** `shapes` front to back; `board` the new board's selrect. */
export function calculateFlexParams(
  shapes: readonly ParamShape[],
  board?: { x: number; y: number },
): FlexParams | undefined {
  const vis = shapes.filter((s) => !s.hidden);
  if (!vis.length) return undefined;
  const centers = vis.map((s) => ({
    x: s.selrect.x + s.selrect.width / 2,
    y: s.selrect.y + s.selrect.height / 2,
  }));
  const start = centers[0]!;
  let vx = 0;
  let vy = 0;
  for (const p of centers) {
    vx += p.x - start.x;
    vy += p.y - start.y;
  }
  let angle = 0;
  const len = Math.hypot(vx, vy);
  if (len > 1e-9) {
    const unsigned = (Math.acos(Math.max(-1, Math.min(1, vx / len))) * 180) / Math.PI;
    angle = (vy > 0 ? -unsigned : unsigned) % 360;
    if (angle < 0) angle += 360;
  }
  const t1 = Math.min(Math.abs(angle), Math.abs(angle - 360));
  const t2 = Math.abs(angle - 90);
  const t3 = Math.abs(angle - 180);
  const t4 = Math.abs(angle - 270);
  const tmin = Math.min(t1, t2, t3, t4);
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const dir = close(tmin, t1)
    ? 'row'
    : close(tmin, t2)
      ? 'column-reverse'
      : close(tmin, t3)
        ? 'row-reverse'
        : 'column';
  const xs = vis.flatMap((s) => [s.selrect.x, s.selrect.x + s.selrect.width]);
  const ys = vis.flatMap((s) => [s.selrect.y, s.selrect.y + s.selrect.height]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const row = dir === 'row' || dir === 'row-reverse';
  const n = vis.length;
  const sumW = vis.reduce((a, s) => a + s.selrect.width, 0);
  const sumH = vis.reduce((a, s) => a + s.selrect.height, 0);
  const columnGap = n > 1 && row ? (maxX - minX - sumW) / (n - 1) : 0;
  const rowGap = n > 1 && !row ? (maxY - minY - sumH) / (n - 1) : 0;
  const out: FlexParams = {
    layoutFlexDir: dir,
    layoutGap: { rowGap: Math.max(rowGap, 0), columnGap: Math.max(columnGap, 0) },
  };
  if (board) {
    const p1 = Math.max(0, minY - board.y);
    const p2 = Math.max(0, minX - board.x);
    out.layoutPadding = { p1, p2, p3: p1, p4: p2 };
  }
  return out;
}
