import type { Stroke, StrokeStyle } from '@penpot-tools/converter/types';
import type { PickedComputedStyle } from '../types';
import { parseColor, parsePx } from '../build/css';

const STROKE_STYLE: Record<string, StrokeStyle> = {
  solid: 'solid',
  dashed: 'dashed',
  dotted: 'dotted',
};

/**
 * Match the lengths-only portion of an outer-stroke `box-shadow`: `0 0 0 Npx`.
 * Chrome's computed `box-shadow` serializes the color at the START of the
 * entry (e.g. `rgb(...) 0px 0px 0px 3px`), so we extract the color separately
 * before testing this pattern.
 */
const OUTER_STROKE_LENGTHS_RE = /^\s*0(?:px)?\s+0(?:px)?\s+0(?:px)?\s+(-?\d+(?:\.\d+)?)px\s*$/;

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
  if (!value || value === 'none') return [];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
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
  const css = style as unknown as Record<string, string | undefined>;
  const sides = SIDES.map((side) => {
    const st = (css[`border${side}Style`] ?? style.borderTopStyle ?? 'solid').toLowerCase();
    const width =
      st === 'none' || st === 'hidden' ? 0 : (parsePx(css[`border${side}Width`] ?? '') ?? 0);
    return { width, style: st, color: css[`border${side}Color`] ?? style.borderTopColor };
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
  for (let i = 0; i < shadows.length; i++) {
    let entry = shadows[i]!.trim();
    let inset = false;
    if (/(^|\s)inset(\s|$)/.test(entry)) {
      inset = true;
      entry = entry.replace(/(^|\s)inset(\s|$)/, ' ').trim();
    }
    // Pull the color off (it can be at the start OR end depending on browser).
    // Chrome computed style puts it first; authored CSS often puts it last.
    let lengthsPart: string | null = null;
    let colorStr: string | null = null;
    let m = entry.match(/^(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8})\s+(.+)$/);
    if (m) {
      colorStr = m[1]!;
      lengthsPart = m[2]!;
    } else {
      m = entry.match(/^(.+?)\s+(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8})\s*$/);
      if (m) {
        lengthsPart = m[1]!;
        colorStr = m[2]!;
      }
    }
    if (!colorStr || !lengthsPart) continue;
    const lm = lengthsPart.match(OUTER_STROKE_LENGTHS_RE);
    if (!lm) continue;
    const width = Number(lm[1]);
    const color = parseColor(colorStr);
    if (!color || width <= 0) continue;
    strokes.push({
      strokeColor: color.hex,
      strokeOpacity: color.opacity,
      strokeStyle: 'solid',
      strokeWidth: width,
      strokeAlignment: inset ? 'inner' : 'outer',
    });
    consumed.add(i);
  }

  return { strokes, consumedShadowIndices: consumed };
}
