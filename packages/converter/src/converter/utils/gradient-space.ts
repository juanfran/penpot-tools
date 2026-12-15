import type { Gradient } from '../../penpot.types';

/**
 * Which of Penpot's renderers a stored gradient is meant for. Both read a
 * gradient's `startX/startY/endX/endY` as fractions of the shape's box, but:
 *
 * - `svg` (the classic SVG renderer, `main/ui/shapes/gradients.cljs`, the
 *   editor's default under the `render-switch` flag unless the profile chose
 *   WebGL): an SVG `<linearGradient>` in `objectBoundingBox` units, so its
 *   colour lines are perpendicular to start → end **in the unit box** and
 *   lean with the box's aspect ratio;
 * - `wasm` (`render-wasm/src/shapes/fills.rs`): a Skia linear shader
 *   between the points scaled to pixels, colour lines perpendicular to
 *   start → end **in pixels**, as CSS draws an angle.
 *
 * On a square box, or along an axis, the two agree; on any other box an
 * angled gradient lands at another angle. Same `writeRenderer` choice as the
 * layout pass (docs/write-engine.md, "Which layout the editor runs").
 */
export type GradientRenderer = 'wasm' | 'svg';

/**
 * A linear gradient read in pixel space (render-wasm, CSS) → the stored
 * points the SVG renderer draws the same way on a `width × height` box.
 * The start stays; the end moves so the colour lines keep their pixel angle
 * and the stops their positions. Radial gradients are returned as they are.
 */
export function linearToBoxUnits(g: Gradient, width: number, height: number): Gradient {
  if (g.type !== 'linear' || !(width > 0) || !(height > 0)) return g;
  const dx = (g.endX - g.startX) * width;
  const dy = (g.endY - g.startY) * height;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return g;
  // gradient of the colour parameter over unit-box coordinates
  const gx = (width * dx) / len2;
  const gy = (height * dy) / len2;
  const n2 = gx * gx + gy * gy;
  return { ...g, endX: g.startX + gx / n2, endY: g.startY + gy / n2 };
}

/** Inverse of {@link linearToBoxUnits}: stored points as the SVG renderer reads them → pixel space. */
export function linearFromBoxUnits(g: Gradient, width: number, height: number): Gradient {
  if (g.type !== 'linear' || !(width > 0) || !(height > 0)) return g;
  const ux = g.endX - g.startX;
  const uy = g.endY - g.startY;
  const len2 = ux * ux + uy * uy;
  if (len2 < 1e-18) return g;
  // gradient of the colour parameter over pixels, then back to fractions
  const hx = ux / width / len2;
  const hy = uy / height / len2;
  const n2 = hx * hx + hy * hy;
  return { ...g, endX: g.startX + hx / n2 / width, endY: g.startY + hy / n2 / height };
}

/** The pixel-space form of a stored gradient as `renderer` draws it. */
export function gradientInPixels(
  g: Gradient,
  box: { width: number; height: number; renderer?: GradientRenderer },
): Gradient {
  return box.renderer === 'svg' ? linearFromBoxUnits(g, box.width, box.height) : g;
}
