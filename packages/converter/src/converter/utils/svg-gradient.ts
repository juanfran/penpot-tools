import type { Gradient, GeomMatrix, GeomRect, ShapeCommon } from '../../penpot.types';
import { hexOpacityToCss } from './color';
import { num } from './css';
import { shapeBox } from './geometry';
import { tag } from './html';
import { gradientInPixels, type GradientRenderer } from './gradient-space';
import { IDENTITY_MATRIX, multiplyMatrix } from './transform';

interface GradientFrame {
  selrect: GeomRect;
  transform?: GeomMatrix | null;
}

/** The frame of `shape`'s gradients, drawn from (`ox`, `oy`) instead of the page's origin. */
export function gradientFrame(shape: ShapeCommon, ox: number, oy: number): GradientFrame {
  const b = shapeBox(shape);
  return { selrect: { ...b, x: b.x - ox, y: b.y - oy }, transform: shape.transform };
}

/**
 * A Penpot gradient (`fillColorGradient` / `strokeColorGradient`) as an SVG
 * `<linearGradient>` / `<radialGradient>` in page space, for shapes drawn as
 * page-coordinate `<svg>` (paths).
 *
 * Penpot stores start/end in the unit box of the shape's `selrect`, in its
 * unrotated frame (`transform` applies around the selrect centre); its
 * renderer works in pixels of that frame: linear colour lines are
 * perpendicular to start→end in pixels, radial is an ellipse centred at
 * start with one semi-axis start→end and the other `width · W/H` times it.
 * Same model as penpot-geom's `gradientToPage` (not imported: penpot-geom
 * depends on this package).
 */
export function svgGradient(
  stored: Gradient,
  frame: GradientFrame,
  id: string,
  /** The renderer the stored points are drawn by (`gradient-space.ts`; default `wasm`). */
  renderer?: GradientRenderer,
): string {
  const { x, y, width: W, height: H } = frame.selrect;
  const g = gradientInPixels(stored, { width: W, height: H, renderer });
  const s = { x: g.startX * W, y: g.startY * H };
  const v = { x: g.endX * W - s.x, y: g.endY * H - s.y };
  const k = g.type === 'radial' && Math.hypot(v.x, v.y) > 0 ? (g.width * W) / H : 1;
  // canonical gradient space → frame pixels (relative to the selrect origin)
  const local = { a: v.x, b: v.y, c: -v.y * k, d: v.x * k, e: s.x, f: s.y };
  const cx = x + W / 2;
  const cy = y + H / 2;
  const t = frame.transform ?? IDENTITY_MATRIX;
  // frame pixels → page: translate to the selrect, then the shape's linear
  // transform around its centre.
  const toPage = multiplyMatrix(
    { a: t.a, b: t.b, c: t.c, d: t.d, e: cx - t.a * cx - t.c * cy, f: cy - t.b * cx - t.d * cy },
    { a: 1, b: 0, c: 0, d: 1, e: x, f: y },
  );
  const m = multiplyMatrix(toPage, local);
  const stops = g.stops
    .map((st) =>
      tag('stop', { offset: num(st.offset), 'stop-color': hexOpacityToCss(st.color, st.opacity) }),
    )
    .join('');
  const transform = `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map((v) => num(v)).join(' ')})`;
  return g.type === 'linear'
    ? tag(
        'linearGradient',
        {
          id,
          gradientUnits: 'userSpaceOnUse',
          x1: '0',
          y1: '0',
          x2: '1',
          y2: '0',
          gradientTransform: transform,
        },
        stops,
      )
    : tag(
        'radialGradient',
        {
          id,
          gradientUnits: 'userSpaceOnUse',
          cx: '0',
          cy: '0',
          r: '1',
          gradientTransform: transform,
        },
        stops,
      );
}
