import type { Stroke } from '../../penpot.types';
import { hexOpacityToCss } from '../utils/color';
import { colorTokenVar } from '../tokens';
import { decl } from '../decl';

const STROKE_STYLE_VALUE: Record<string, string> = {
  solid: 'solid',
  dashed: 'dashed',
  dotted: 'dotted',
};

export function solidStrokeToStyle(
  stroke: Stroke,
  strokeTokenName?: string,
  tokens?: Map<string, string>,
): string {
  if (!stroke.strokeColor && !stroke.strokeWidth) {
    return '';
  }

  const rawColor = stroke.strokeColor
    ? hexOpacityToCss(stroke.strokeColor, stroke.strokeOpacity)
    : 'transparent';
  const color =
    (strokeTokenName &&
      colorTokenVar(strokeTokenName, tokens, stroke.strokeColor, stroke.strokeOpacity)) ||
    rawColor;
  const width = stroke.strokeWidth ?? 1;
  const alignment = stroke.strokeAlignment ?? 'center';

  if (alignment === 'outer') {
    return decl.boxShadow(`0 0 0 ${width}px ${color}`);
  }

  // inner and center alignment — border is drawn inside the element's dimensions
  // (box-sizing: border-box keeps it within bounds).
  const borderStyle = stroke.strokeStyle
    ? (STROKE_STYLE_VALUE[stroke.strokeStyle] ?? 'solid')
    : 'solid';
  const sides = strokeSideWidths(stroke);
  if (sides.every((w) => w === sides[0]))
    return decl.border(`${sides[0]}px ${borderStyle} ${color}`);
  // Per-side widths (Penpot's stroke-per-side): one shorthand per drawn side.
  const SIDE_DECL = [decl.borderTop, decl.borderRight, decl.borderBottom, decl.borderLeft];
  return sides
    .flatMap((w, i) => (w > 0 ? [SIDE_DECL[i]!(`${w}px ${borderStyle} ${color}`)] : []))
    .join(' ');
}

/**
 * Widths of the four sides (top, right, bottom, left): Penpot ≥ 2.19 stores
 * `strokeWidthTop/Right/Bottom/Left` when they differ (`strokeWidth` is then
 * the top one); otherwise every side is `strokeWidth`.
 */
export function strokeSideWidths(stroke: Stroke): [number, number, number, number] {
  const w = stroke.strokeWidth ?? 1;
  const keys = [
    'strokeWidthTop',
    'strokeWidthRight',
    'strokeWidthBottom',
    'strokeWidthLeft',
  ] as const;
  if (!keys.some((k) => typeof stroke[k] === 'number')) return [w, w, w, w];
  return keys.map((k) => (typeof stroke[k] === 'number' ? stroke[k]! : w)) as [
    number,
    number,
    number,
    number,
  ];
}
