import type { BoolShape, Gradient, HexColor } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { tag } from '../utils/html';
import { mergeStyles } from '../utils/style';
import { combinedTransformStyle, resolvePositionOutput } from '../visual/position';
import { IDENTITY_MATRIX } from '../utils/transform';
import { baseStylesNoTransform } from '../visual/base';
import { decl } from '../decl';
import { hexOpacityToCss } from '../utils/color';
import { num } from '../utils/css';
import { shapeBox } from '../utils/geometry';
import { svgSizeAttrs } from './vector-svg';
import { compactPathD, pathContentToD, svgNum } from '../utils/path-content';
import { gradientFrame, svgGradient } from '../utils/svg-gradient';

export function renderBool(shape: BoolShape, ctx: ConverterContext): string {
  // Bool content is stored in page coordinates with rotation already applied,
  // so no CSS transform, and the svg must not clip the corners that stick out
  // of the unrotated selrect (same as paths).
  const base = mergeStyles(
    baseStylesNoTransform(shape),
    combinedTransformStyle(shape, ctx, IDENTITY_MATRIX),
  );

  const fills = shape.fills ?? [];
  const strokes = shape.strokes ?? [];

  const firstFill = fills[0];
  const firstStroke = strokes[0];

  const strokeWidthAttr = firstStroke?.strokeWidth ? String(firstStroke.strokeWidth) : undefined;

  const box = shapeBox(shape);
  // Code export: path data shifted into the svg's box and rounded, no
  // translate (null = data it can't shift, keep the translate).
  const compactD = ctx.compact ? compactPathD(shape.content, box.x, box.y) : null;
  const n = ctx.compact ? svgNum : String;

  const inBox = compactD !== null;
  const frame = gradientFrame(shape, inBox ? box.x : 0, inBox ? box.y : 0);
  let defs = '';
  const paint = (
    kind: 'fill' | 'stroke',
    gradient: Gradient | undefined,
    color: HexColor | undefined,
    opacity: number | undefined,
  ) => {
    if (!gradient) return { color: color && hexOpacityToCss(color, opacity) };
    const id = `${kind}-grad-${shape.id}`;
    defs += svgGradient(gradient, frame, id, ctx.renderer);
    return {
      color: `url(#${id})`,
      opacity: opacity !== undefined && opacity < 1 ? num(opacity) : undefined,
    };
  };
  const fill = paint(
    'fill',
    firstFill?.fillColorGradient,
    firstFill?.fillColor,
    firstFill?.fillOpacity,
  );
  const stroke = paint(
    'stroke',
    firstStroke?.strokeColorGradient,
    firstStroke?.strokeColor,
    firstStroke?.strokeOpacity,
  );

  const pathEl = tag('path', {
    d: compactD ?? pathContentToD(shape.content),
    transform: compactD !== null ? undefined : `translate(${-box.x}, ${-box.y})`,
    fill: fill.color ?? 'none',
    'fill-opacity': fill.opacity,
    'fill-rule': shape.svgAttrs?.fillRule,
    'clip-rule': shape.svgAttrs?.clipRule,
    stroke: stroke.color,
    'stroke-opacity': stroke.opacity,
    'stroke-width': strokeWidthAttr,
  });

  const posStyle = resolvePositionOutput(shape, ctx);
  const style = mergeStyles(posStyle, base, decl.overflow('visible'));

  return tag(
    'svg',
    {
      'data-id': shape.id,
      'data-type': shape.type,
      ...svgSizeAttrs(ctx, style, n(box.width), n(box.height)),
      viewBox: ctx.compact ? `0 0 ${n(box.width)} ${n(box.height)}` : undefined,
      xmlns: ctx.compact ? undefined : 'http://www.w3.org/2000/svg',
      style: style || undefined,
    },
    (defs ? tag('defs', {}, defs) : '') + pathEl,
  );
}
