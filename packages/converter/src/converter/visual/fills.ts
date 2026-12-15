import type { Fill, Gradient, GradientStop } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { hexOpacityToCss } from '../utils/color';
import { tokenToCssVar } from '../tokens';
import { decl } from '../decl';
import { gradientInPixels, type GradientRenderer } from '../utils/gradient-space';

function gradientStopToCss(stop: GradientStop, offset = stop.offset): string {
  const color = hexOpacityToCss(stop.color, stop.opacity);
  return `${color} ${fmt2(offset * 100)}%`;
}

/** Up to 2 decimals, no trailing zeros, no -0. */
function fmt2(n: number): string {
  const r = Math.round(n * 100) / 100;
  return String(r === 0 ? 0 : r);
}

/** Size of the box a gradient paints (its start/end are fractions of it). */
export interface GradientBox {
  width: number;
  height: number;
  /**
   * The renderer the stored points are drawn by (default `wasm`: pixel
   * space; `svg`: the unit box, see `utils/gradient-space.ts`).
   */
  renderer?: GradientRenderer;
}

/**
 * CSS `linear-gradient(...)` drawing exactly what Penpot draws.
 *
 * Penpot stores start/end as fractions of the shape's box and paints the
 * gradient between those points in pixel space. A CSS angle is a pixel-space
 * direction, and CSS places 0%/100% at the ends of a line through the centre
 * of length |w·sinθ| + |h·cosθ|. So the angle is taken from the scaled
 * vector (a `160deg` import on a 300×100 box stays 160deg, not the 173deg of
 * the unscaled one) and each stop is re-projected onto the CSS line. Without
 * a box, a unit square is assumed. `box.renderer: 'svg'` reads the points as
 * Penpot's SVG renderer does (in the unit box) instead.
 */
export function linearGradientCss(stored: Gradient, box?: GradientBox): string {
  const w = box && box.width > 0 ? box.width : 1;
  const h = box && box.height > 0 ? box.height : 1;
  // what the renderer draws, as a pixel-space gradient
  const gradient = box ? gradientInPixels(stored, { ...box, width: w, height: h }) : stored;
  const sx = gradient.startX * w;
  const sy = gradient.startY * h;
  const dx = gradient.endX * w - sx;
  const dy = gradient.endY * h - sy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    return `linear-gradient(180deg, ${gradient.stops.map((st) => gradientStopToCss(st)).join(', ')})`;
  }
  const ux = dx / len;
  const uy = dy / len;
  const angle = ((Math.atan2(ux, -uy) * 180) / Math.PI + 360) % 360;
  // CSS gradient line: through the centre, 0% at centre − u·L/2.
  const L = Math.abs(w * ux) + Math.abs(h * uy);
  const base = (sx - (w / 2 - (ux * L) / 2)) * ux + (sy - (h / 2 - (uy * L) / 2)) * uy;
  const stops = gradient.stops
    .map((st) => gradientStopToCss(st, (base + st.offset * len) / L))
    .join(', ');
  const deg = fmt2(angle) === '360' ? '0' : fmt2(angle);
  return `linear-gradient(${deg}deg, ${stops})`;
}

export function linearGradientToStyle(gradient: Gradient, box?: GradientBox): string {
  return decl.background(linearGradientCss(gradient, box));
}

export function radialGradientToStyle(gradient: Gradient): string {
  const dx = gradient.endX - gradient.startX;
  const dy = gradient.endY - gradient.startY;
  const radius = Math.sqrt(dx * dx + dy * dy);

  const centerX = Math.round(gradient.startX * 100);
  const centerY = Math.round(gradient.startY * 100);

  const stops = gradient.stops.map((st) => gradientStopToCss(st)).join(', ');

  if (radius === 0) {
    return decl.background(`radial-gradient(circle at 50% 50%, ${stops})`);
  }

  return decl.background(`radial-gradient(circle at ${centerX}% ${centerY}%, ${stops})`);
}

export function solidFillToStyle(fill: Fill): string {
  if (!fill.fillColor) return '';
  const cssColor = hexOpacityToCss(fill.fillColor, fill.fillOpacity);
  return decl.backgroundColor(cssColor);
}

/**
 * CSS `background-size` of an image fill. Penpot draws it with
 * `preserveAspectRatio` "xMidYMid slice" when `keepAspectRatio` is set and
 * "none" (stretched over the box) when it is not.
 */
export function imageFillSize(fill: Fill): string {
  return fill.fillImage?.keepAspectRatio ? 'cover' : '100% 100%';
}

export function imageFillToStyle(fill: Fill, ctx: ConverterContext): string {
  if (!fill.fillImage) return '';
  const url = ctx.resolveImageUrl(fill.fillImage.id);
  const safeUrl = url.replace(/'/g, '%27');
  return [
    decl.backgroundImage(`url('${safeUrl}')`),
    decl.backgroundSize(imageFillSize(fill)),
    decl.backgroundPosition('center'),
    decl.backgroundRepeat('no-repeat'),
  ].join(' ');
}

/** CSS image value for a Penpot gradient fill (`box`: see {@link linearGradientCss}). */
export function gradientToImageValue(gradient: Gradient, box?: GradientBox): string {
  if (gradient.type === 'linear') return linearGradientCss(gradient, box);
  const stops = gradient.stops.map((st) => gradientStopToCss(st)).join(', ');
  const dx = gradient.endX - gradient.startX;
  const dy = gradient.endY - gradient.startY;
  const radius = Math.sqrt(dx * dx + dy * dy);
  const cx = Math.round(gradient.startX * 100);
  const cy = Math.round(gradient.startY * 100);
  return radius === 0
    ? `radial-gradient(circle at 50% 50%, ${stops})`
    : `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
}

function solidToImageValue(fill: Fill): string {
  const color = hexOpacityToCss(fill.fillColor!, fill.fillOpacity);
  return `linear-gradient(${color}, ${color})`;
}

interface BgLayer {
  image: string;
  size: string;
  position: string;
  repeat: string;
}

function fillToBgLayer(fill: Fill, ctx: ConverterContext, box?: GradientBox): BgLayer | null {
  if (fill.fillColorGradient) {
    return {
      image: gradientToImageValue(fill.fillColorGradient, box),
      size: 'auto',
      position: '0% 0%',
      repeat: 'repeat',
    };
  }
  if (fill.fillImage) {
    const url = ctx.resolveImageUrl(fill.fillImage.id).replace(/'/g, '%27');
    return {
      image: `url('${url}')`,
      size: imageFillSize(fill),
      position: 'center',
      repeat: 'no-repeat',
    };
  }
  if (fill.fillColor) {
    return {
      image: solidToImageValue(fill),
      size: 'auto',
      position: '0% 0%',
      repeat: 'repeat',
    };
  }
  return null;
}

export function fillsToOutput(
  fills: Fill[] | null | undefined,
  ctx: ConverterContext,
  fillTokenName?: string,
  shapeBox?: GradientBox,
): string {
  if (!fills || fills.length === 0) return '';
  const box = shapeBox && ctx.renderer ? { ...shapeBox, renderer: ctx.renderer } : shapeBox;

  // A single fully-transparent fill wins over any applied token — Penpot lets a user
  // reference a color token and then override the opacity to 0 to hide the fill.
  if (fills.length === 1 && fills[0].fillOpacity === 0) return '';

  // The actual fill is the source of truth. Penpot keeps `appliedTokens.fill` even
  // after the user overrides the fill (with a different colour, a gradient, an image,
  // or a non-1 opacity), so we only honour the token when the live fill still matches
  // the token's resolved value.
  if (fillTokenName && ctx.tokens?.has(fillTokenName) && fills.length === 1) {
    const fill = fills[0];
    const tokenColor = ctx.tokens.get(fillTokenName)?.toLowerCase();
    const fillColor = fill.fillColor?.toLowerCase();
    const opacity = fill.fillOpacity ?? 1;
    const tokenStillApplies =
      !fill.fillColorGradient &&
      !fill.fillImage &&
      !!fillColor &&
      fillColor === tokenColor &&
      opacity === 1;
    if (tokenStillApplies) {
      return decl.backgroundColor(tokenToCssVar(fillTokenName, ctx.tokens));
    }
  }

  if (fills.length === 1) {
    const fill = fills[0];
    if (fill.fillColorGradient) {
      return fill.fillColorGradient.type === 'linear'
        ? linearGradientToStyle(fill.fillColorGradient, box)
        : radialGradientToStyle(fill.fillColorGradient);
    }
    if (fill.fillImage) return imageFillToStyle(fill, ctx);
    if (fill.fillColor) return solidFillToStyle(fill);
    return '';
  }

  // Multiple fills: build CSS layered background-image.
  // Penpot paints `fills[0]` on top (its renderer draws the list reversed),
  // as CSS paints the first background-image layer on top: same order.
  const layers: BgLayer[] = [];
  for (const fill of fills) {
    const layer = fillToBgLayer(fill, ctx, box);
    if (layer) layers.push(layer);
  }

  if (layers.length === 0) return '';

  return [
    decl.backgroundImage(layers.map((l) => l.image).join(', ')),
    decl.backgroundSize(layers.map((l) => l.size).join(', ')),
    decl.backgroundPosition(layers.map((l) => l.position).join(', ')),
    decl.backgroundRepeat(layers.map((l) => l.repeat).join(', ')),
  ].join(' ');
}
