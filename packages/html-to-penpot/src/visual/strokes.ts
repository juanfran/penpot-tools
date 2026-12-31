import type { Stroke, StrokeStyle } from '@penpot-tools/converter/types';
import type { PickedComputedStyle } from '../types';
import { parseColor, parsePx, splitTopLevel } from '../build/css';
import { parseSingleBoxShadow } from './shadows';

const STROKE_STYLE: Record<string, StrokeStyle> = {
  solid: 'solid',
  dashed: 'dashed',
  dotted: 'dotted',
};

export interface StrokeExtraction {
  strokes: Stroke[];
  /** box-shadow entries already consumed as strokes; pass to the shadow extractor to skip. */
  consumedShadowIndices: Set<number>;
}

/**
 * Split `box-shadow: ..., ..., ...` into individual entries while respecting
 * the parens of `rgb(...)` / `rgba(...)`.
 */
export function splitBoxShadowList(value: string): string[] {
  return !value || value === 'none' ? [] : splitTopLevel(value);
}

const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const;

/**
 * CSS borders → one Penpot stroke, `inner` (borders sit inside a
 * `border-box`). Uniform borders give a plain stroke; per-side widths use
 * Penpot's `strokeWidthTop/Right/Bottom/Left` (the `stroke-per-side`
 * feature: `strokeWidth` stays the top width, like Penpot writes it). Penpot
 * has one colour/style per stroke, so differing side colours keep the widest
 * side's colour and warn.
 */
function borderStroke(style: PickedComputedStyle, warnings?: string[]): Stroke | null {
  const sides = SIDES.map((side) => {
    const st = (style[`border${side}Style`] ?? style.borderTopStyle ?? 'solid').toLowerCase();
    const width =
      st === 'none' || st === 'hidden' ? 0 : (parsePx(style[`border${side}Width`]) ?? 0);
    return { width, style: st, color: style[`border${side}Color`] ?? style.borderTopColor };
  });
  const visible = sides.filter((s) => s.width > 0);
  if (visible.length === 0) return null;
  const main = visible.reduce((a, b) => (b.width > a.width ? b : a));
  const color = parseColor(main.color);
  if (!color) return null;
  if (visible.some((s) => s.color !== main.color || s.style !== main.style)) {
    warnings?.push(
      'per-side border colours/styles differ; Penpot has one colour per stroke, used the widest side',
    );
  }
  const strokeStyle = STROKE_STYLE[main.style];
  if (!strokeStyle) {
    warnings?.push(`border-style "${main.style}" is not supported; drawn solid`);
  }
  const stroke: Stroke = {
    strokeColor: color.hex,
    strokeOpacity: color.opacity,
    strokeStyle: strokeStyle ?? 'solid',
    strokeWidth: sides[0]!.width,
    strokeAlignment: 'inner',
  };
  const uniform = sides.every((s) => s.width === sides[0]!.width);
  if (!uniform) {
    Object.assign(stroke, {
      strokeWidthTop: sides[0]!.width,
      strokeWidthRight: sides[1]!.width,
      strokeWidthBottom: sides[2]!.width,
      strokeWidthLeft: sides[3]!.width,
    });
  }
  return stroke;
}

/** `outline` → an `outer` stroke (an offset can't be expressed; warned). */
function outlineStroke(style: PickedComputedStyle, warnings?: string[]): Stroke | null {
  const st = (style.outlineStyle ?? 'none').toLowerCase();
  const width = parsePx(style.outlineWidth ?? '') ?? 0;
  if (st === 'none' || width <= 0) return null;
  const color = parseColor(style.outlineColor ?? '');
  if (!color || color.opacity === 0) return null;
  const offset = parsePx(style.outlineOffset ?? '0px') ?? 0;
  if (offset !== 0)
    warnings?.push(`outline-offset ${offset}px is not supported; outline drawn on the edge`);
  return {
    strokeColor: color.hex,
    strokeOpacity: color.opacity,
    strokeStyle: STROKE_STYLE[st] ?? 'solid',
    strokeWidth: width,
    strokeAlignment: 'outer',
  };
}

/**
 * Inspect computed style and box-shadow list, returning Penpot strokes plus the
 * indices of box-shadow entries we consumed (so they don't double up as Shadows).
 *
 * - `border` (uniform or per side) → stroke `inner`
 * - `outline` → stroke `outer`
 * - `box-shadow: 0 0 0 Npx color` → stroke `outer`
 * - `box-shadow: inset 0 0 0 Npx color` → stroke `inner`
 *
 * Penpot paints strokes last-to-first like fills; CSS paints the box-shadow
 * ring under the border, so the border comes first.
 */
export function strokesFromComputed(
  style: PickedComputedStyle,
  warnings?: string[],
): StrokeExtraction {
  const strokes: Stroke[] = [];
  const consumed = new Set<number>();

  const border = borderStroke(style, warnings);
  if (border) strokes.push(border);
  const outline = outlineStroke(style, warnings);
  if (outline) strokes.push(outline);

  const shadows = splitBoxShadowList(style.boxShadow);
  shadows.forEach((entry, i) => {
    const ring = parseSingleBoxShadow(entry);
    if (!ring || ring.offsetX || ring.offsetY || ring.blur || ring.spread <= 0) return;
    strokes.push({
      strokeColor: ring.color.color!,
      strokeOpacity: ring.color.opacity!,
      strokeStyle: 'solid',
      strokeWidth: ring.spread,
      strokeAlignment: ring.style === 'inner-shadow' ? 'inner' : 'outer',
    });
    consumed.add(i);
  });

  return { strokes, consumedShadowIndices: consumed };
}
