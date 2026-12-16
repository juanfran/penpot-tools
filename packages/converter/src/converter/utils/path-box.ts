import type { LayoutItemMargin, ShapeCommon } from '../../penpot.types';
import { shapeBox, type ShapeBox } from './geometry';

/**
 * Room added on each side of a straight line's zero axis. A strictly
 * horizontal or vertical path has a selrect 0.01 high / wide: Chromium does
 * not paint a sub-pixel svg viewport at all, even with `overflow: visible`,
 * so the stroke and its markers would vanish.
 */
export const DEGENERATE_PAD = 16;

export interface PathSvgBox extends ShapeBox {
  /** Room added above / below and left / right of the drawing. */
  top: number;
  bottom: number;
  left: number;
  right: number;
  /**
   * In-flow flex / grid item: the layout margins to print with this box, so
   * its margin box stays the layer's (selrect + stored margins). Undefined
   * when nothing was moved into the box.
   */
  margin?: LayoutItemMargin;
}

const clean = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * The `<svg>` box a path layer is drawn in: its selrect, grown on an axis
 * under 1px so a straight line is painted.
 *
 * Outside a layout (and for an absolute item) it grows by `DEGENERATE_PAD`
 * on both sides; the renderer shifts it back. An in-flow flex / grid item is
 * placed by its CSS box, so the box grows into the layout margins on that
 * axis (what the import's `keepSvgBox` stored for the svg's viewport around
 * the line: an authored `<svg height="2">` divider reads back as that svg),
 * and by `DEGENERATE_PAD` minus the margin when that leaves it under 1px.
 * The margins returned keep the layout box, and re-importing the svg turns
 * the viewport around the line back into the same margins.
 */
export function pathSvgBox(shape: ShapeCommon, flowItem: boolean): PathSvgBox {
  const box = shapeBox(shape);
  const out: PathSvgBox = { ...box, top: 0, bottom: 0, left: 0, right: 0 };
  const stored = shape.layoutItemMargin;
  const m = {
    m1: stored?.m1 ?? 0,
    m2: stored?.m2 ?? 0,
    m3: stored?.m3 ?? 0,
    m4: stored?.m4 ?? 0,
  };
  let moved = false;
  const grow = (size: number, a: number, b: number, sizing: string | undefined) => {
    if (size >= 1) return null;
    // a `fill` axis takes its size from the layout: only the viewport grows
    if (!flowItem || sizing === 'fill')
      return { a: DEGENERATE_PAD, b: DEGENERATE_PAD, flow: false };
    let ga = Math.max(0, a);
    let gb = Math.max(0, b);
    if (size + ga + gb < 1) ga = gb = DEGENERATE_PAD;
    return { a: ga, b: gb, flow: true };
  };
  const v = grow(box.height, m.m1, m.m3, shape.layoutItemVSizing);
  if (v) {
    out.top = v.a;
    out.bottom = v.b;
    out.y = clean(box.y - v.a);
    out.height = clean(box.height + v.a + v.b);
    if (v.flow) {
      m.m1 = clean(m.m1 - v.a);
      m.m3 = clean(m.m3 - v.b);
      moved = true;
    }
  }
  const h = grow(box.width, m.m4, m.m2, shape.layoutItemHSizing);
  if (h) {
    out.left = h.a;
    out.right = h.b;
    out.x = clean(box.x - h.a);
    out.width = clean(box.width + h.a + h.b);
    if (h.flow) {
      m.m4 = clean(m.m4 - h.a);
      m.m2 = clean(m.m2 - h.b);
      moved = true;
    }
  }
  if (moved) out.margin = m;
  return out;
}

/**
 * A path flex / grid item as its layout styles should see it: the svg box of
 * `pathSvgBox` with the margins that keep its layout box. Other shapes as is.
 */
export function layoutItemOfPath<S extends ShapeCommon>(shape: S): S {
  if (shape.type !== 'path' || shape.layoutItemAbsolute) return shape;
  const b = pathSvgBox(shape, true);
  if (!b.margin) return shape;
  return {
    ...shape,
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    selrect: { ...shape.selrect, x: b.x, y: b.y, width: b.width, height: b.height },
    layoutItemMargin: { ...shape.layoutItemMargin, ...b.margin },
  } as S;
}
