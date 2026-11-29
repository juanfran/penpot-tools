import type { Gradient, GradientStop } from '@penpot-tools/converter/types';
import { applyToPoint, invert, multiply, translate } from './matrix.ts';
import type { Matrix, Point, Rect } from './types.ts';

/**
 * Penpot gradients (`fillColorGradient` / `strokeColorGradient`) ⇄ gradients
 * placed in page space.
 *
 * Penpot stores `startX/startY/endX/endY` in the unit box of the shape's
 * `selrect` (0..1, in the shape's own unrotated frame: the shape `transform`
 * applies on top). The editor's renderer (render-wasm, Penpot's default
 * since 2.x: `render-wasm/src/shapes/fills.rs`) works in pixels of that
 * frame: start = selrect.origin + start·size, likewise end, and
 * - linear: colour lines perpendicular to start→end, in pixels;
 * - radial: an ellipse centred at start, one semi-axis along start→end
 *   (|end − start| px), the other perpendicular to it,
 *   `width · W/H · |end − start|` px long.
 * `width` is ignored by linear gradients (Penpot writes 1).
 *
 * Both are affine images of a canonical gradient, so any gradient placed by
 * an affine matrix (SVG `gradientUnits` + `gradientTransform`, skew included)
 * converts exactly. Penpot's legacy SVG renderer
 * (`frontend/src/app/main/ui/shapes/gradients.cljs`) works in the unit box
 * instead; the two agree when the gradient is axis-aligned or the box is
 * square (the CSS gradient import has the same property).
 */

/**
 * A gradient in page coordinates: `matrix` maps the canonical gradient
 * space onto the page. Linear: the gradient runs from (0,0) (t = 0) to
 * (1,0) (t = 1), colour lines are x = t. Radial: t is the distance to the
 * origin (the unit circle is t = 1).
 */
export interface PageGradient {
  type: 'linear' | 'radial';
  matrix: Matrix;
  stops: GradientStop[];
}

/** The part of a shape's geometry a gradient is relative to. */
export interface GradientFrame {
  selrect: Rect;
  /** The shape's linear transform around the selrect centre (identity for new paths). */
  transform?: Matrix | null;
}

export type { Gradient, GradientStop };

/** Shape-frame pixels (page units, unrotated) → page. */
function framePxToPage(frame: GradientFrame): Matrix {
  const r = frame.selrect;
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const t = frame.transform ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return multiply(
    translate(cx, cy),
    { ...t, e: 0, f: 0 },
    translate(-cx, -cy),
    translate(r.x, r.y),
  );
}

/** Penpot gradient of a shape → the same gradient placed in page space. */
export function gradientToPage(g: Gradient, frame: GradientFrame): PageGradient {
  const { width: W, height: H } = frame.selrect;
  const s = { x: g.startX * W, y: g.startY * H };
  const v = { x: g.endX * W - s.x, y: g.endY * H - s.y };
  let local: Matrix;
  if (g.type === 'linear') {
    local = { a: v.x, b: v.y, c: -v.y, d: v.x, e: s.x, f: s.y };
  } else {
    const len = Math.hypot(v.x, v.y);
    const k = len > 0 ? (g.width * W) / H : 0;
    local = { a: v.x, b: v.y, c: -v.y * k, d: v.x * k, e: s.x, f: s.y };
  }
  return { type: g.type, matrix: multiply(framePxToPage(frame), local), stops: g.stops };
}

const round = (n: number) => {
  const r = Math.round(n * 1e9) / 1e9;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * A page-space gradient → the Penpot gradient of a shape with geometry
 * `frame`. Null when it is degenerate (zero length, singular matrix) or has
 * no stops.
 */
export function gradientFromPage(pg: PageGradient, frame: GradientFrame): Gradient | null {
  if (pg.stops.length === 0) return null;
  const toFrame = invert(framePxToPage(frame));
  if (!toFrame) return null;
  const q = multiply(toFrame, pg.matrix);
  const { width: W, height: H } = frame.selrect;
  if (!(W > 0 && H > 0)) return null;
  const s = { x: q.e, y: q.f };
  let end: Point;
  let width = 1;
  if (pg.type === 'linear') {
    // Colour lines run along the image of the y axis; the t = 1 line goes
    // through the image of (1, 0).
    const ylen = Math.hypot(q.c, q.d);
    if (ylen === 0) return null;
    const n = { x: -q.d / ylen, y: q.c / ylen };
    const along = q.a * n.x + q.b * n.y;
    if (Math.abs(along) < 1e-12) return null;
    end = { x: s.x + n.x * along, y: s.y + n.y * along };
  } else {
    // The image of the unit circle: an ellipse with M·Mᵀ = K.
    const k00 = q.a * q.a + q.c * q.c;
    const k01 = q.a * q.b + q.c * q.d;
    const k11 = q.b * q.b + q.d * q.d;
    let u: Point;
    let major: number;
    let minor: number;
    if (Math.abs(k01) <= 1e-12 * (k00 + k11)) {
      // Axis-aligned: put the end on the vertical radius (as the CSS import does).
      u = { x: 0, y: 1 };
      major = Math.sqrt(k11);
      minor = Math.sqrt(k00);
    } else {
      const mean = (k00 + k11) / 2;
      const disc = Math.sqrt(((k00 - k11) / 2) ** 2 + k01 * k01);
      const l1 = mean + disc;
      const l2 = Math.max(0, mean - disc);
      const ex = k01;
      const ey = l1 - k00;
      const el = Math.hypot(ex, ey);
      u = { x: ex / el, y: ey / el };
      major = Math.sqrt(l1);
      minor = Math.sqrt(l2);
    }
    if (!(major > 0)) return null;
    end = { x: s.x + u.x * major, y: s.y + u.y * major };
    width = ((minor / major) * H) / W;
  }
  return {
    type: pg.type,
    startX: round(s.x / W),
    startY: round(s.y / H),
    endX: round(end.x / W),
    endY: round(end.y / H),
    width: round(width),
    stops: pg.stops as [GradientStop, ...GradientStop[]],
  };
}

/** Re-express a shape's gradient after the shape was moved by `m` (page space) to geometry `to`. */
export function remapGradient(
  g: Gradient,
  from: GradientFrame,
  m: Matrix,
  to: GradientFrame,
): Gradient | null {
  const pg = gradientToPage(g, from);
  return gradientFromPage({ ...pg, matrix: multiply(m, pg.matrix) }, to);
}

/**
 * Whether every point of `pts` (page space) lies where t ∈ [0, 1], i.e.
 * the spread method (pad / reflect / repeat) makes no difference there.
 */
export function gradientCovers(pg: PageGradient, pts: readonly Point[]): boolean {
  const inv = invert(pg.matrix);
  if (!inv) return false;
  const eps = 1e-6;
  return pts.every((p) => {
    const c = applyToPoint(inv, p);
    if (pg.type === 'linear') return c.x >= -eps && c.x <= 1 + eps;
    return Math.hypot(c.x, c.y) <= 1 + eps;
  });
}
