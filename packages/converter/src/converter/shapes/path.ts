import type { PathShape, StrokeCap } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { tag } from '../utils/html';
import { mergeStyles } from '../utils/style';
import { decl } from '../decl';
import { combinedTransformStyle, resolvePositionOutput } from '../visual/position';
import { IDENTITY_MATRIX } from '../utils/transform';
import { blendModeToStyle, opacityToStyle, hiddenToStyle } from '../visual/blend';
import { blurToStyle } from '../visual/blur';
import { shadowsToStyle } from '../visual/shadows';
import { radiusToStyle } from '../visual/radius';
import { hexOpacityToCss } from '../utils/color';
import { num } from '../utils/css';
import { shapeBox } from '../utils/geometry';
import { svgSizeAttrs } from './vector-svg';
import { compactPathD, pathContentToD, svgNum } from '../utils/path-content';
import { svgGradient } from '../utils/svg-gradient';

function buildMarkerDef(capType: StrokeCap, color: string, id: string): string | null {
  if (!capType || capType === 'round' || capType === 'square') return null;

  let inner: string;
  let viewBox: string;
  let refX: string;
  let refY: string;
  let markerWidth: string;
  let markerHeight: string;

  switch (capType) {
    case 'line-arrow':
      viewBox = '0 0 3 6';
      refX = '2';
      refY = '3';
      markerWidth = '8.5';
      markerHeight = '8.5';
      inner = tag('path', {
        d: 'M 0.5 0.5 L 3 3 L 0.5 5.5 L 0 5 L 2 3 L 0 1 z',
        fill: color,
        'fill-opacity': '1',
      });
      break;
    case 'triangle-arrow':
      viewBox = '0 0 6 6';
      refX = '3';
      refY = '3';
      markerWidth = '8.5';
      markerHeight = '8.5';
      inner = tag('path', {
        d: 'M 0 0 L 6 3 L 0 6 z',
        fill: color,
        'fill-opacity': '1',
      });
      break;
    case 'circle-marker':
      viewBox = '0 0 6 6';
      refX = '3';
      refY = '3';
      markerWidth = '5';
      markerHeight = '5';
      inner = tag('circle', { cx: '3', cy: '3', r: '2.5', fill: color, 'fill-opacity': '1' });
      break;
    case 'square-marker':
      viewBox = '0 0 6 6';
      refX = '3';
      refY = '3';
      markerWidth = '5';
      markerHeight = '5';
      inner = tag('rect', {
        x: '0.5',
        y: '0.5',
        width: '5',
        height: '5',
        fill: color,
        'fill-opacity': '1',
      });
      break;
    case 'diamond-marker':
      viewBox = '0 0 6 6';
      refX = '3';
      refY = '3';
      markerWidth = '5';
      markerHeight = '5';
      inner = tag('path', {
        d: 'M 3 0 L 6 3 L 3 6 L 0 3 z',
        fill: color,
        'fill-opacity': '1',
      });
      break;
    default:
      return null;
  }

  return tag(
    'marker',
    { id, viewBox, refX, refY, markerWidth, markerHeight, orient: 'auto-start-reverse' },
    inner,
  );
}

export function renderPath(shape: PathShape, ctx: ConverterContext): string {
  const fills = shape.fills ?? [];
  const strokes = shape.strokes ?? [];

  const firstFill = fills[0];
  const firstStroke = strokes[0];

  const { x, y, width, height } = shapeBox(shape);

  // A strictly vertical or horizontal line (start.x === end.x or
  // start.y === end.y) lands here with selrect.width or selrect.height ≈ 0.
  // The natural svg viewport — width="0.01" height="174" — collapses in
  // Chromium: even with `overflow: visible`, a sub-pixel-wide viewport is not
  // painted at all and the stroke/marker disappear. Inflate the box (and shift
  // it back the same amount) so the viewport has actual paint area while the
  // path coordinates still land where the design expects.
  const DEGENERATE_PAD = 16;
  const inflateX = width < 1 ? DEGENERATE_PAD : 0;
  const inflateY = height < 1 ? DEGENERATE_PAD : 0;
  const svgX = x - inflateX;
  const svgY = y - inflateY;
  const svgWidth = width + 2 * inflateX;
  const svgHeight = height + 2 * inflateY;

  // Code export: draw in the svg's own box (viewBox `0 0 w h`, path data
  // shifted and rounded) instead of page coordinates. Data it can't shift
  // keeps the page-coordinate viewBox.
  const compactD = ctx.compact ? compactPathD(shape.content, svgX, svgY) : null;
  const ox = compactD !== null ? svgX : 0;
  const oy = compactD !== null ? svgY : 0;
  const n = compactD !== null ? svgNum : String;
  const gradFrame =
    compactD !== null
      ? {
          selrect: { ...shapeBox(shape), x: x - ox, y: y - oy },
          transform: shape.transform,
        }
      : shape;

  let fillAttr: string;
  let defsInner = '';
  if (firstFill?.fillImage) {
    const patternId = `img-${shape.id}`;
    const url = ctx.resolveImageUrl(firstFill.fillImage.id);
    const imageEl = tag('image', {
      href: url,
      x: '0',
      y: '0',
      width: n(width),
      height: n(height),
      // Penpot: "xMidYMid slice" only when the fill keeps its aspect ratio.
      preserveAspectRatio: firstFill.fillImage.keepAspectRatio ? 'xMidYMid slice' : 'none',
    });
    const patternEl = tag(
      'pattern',
      {
        id: patternId,
        patternUnits: 'userSpaceOnUse',
        x: n(x - ox),
        y: n(y - oy),
        width: n(width),
        height: n(height),
      },
      imageEl,
    );
    defsInner += patternEl;
    fillAttr = `url(#${patternId})`;
  } else if (firstFill?.fillColorGradient) {
    const gradId = `fill-grad-${shape.id}`;
    defsInner += svgGradient(firstFill.fillColorGradient, gradFrame, gradId, ctx.renderer);
    fillAttr = `url(#${gradId})`;
  } else if (firstFill?.fillColor) {
    fillAttr = hexOpacityToCss(firstFill.fillColor, firstFill.fillOpacity);
  } else {
    fillAttr = 'none';
  }
  const fillOpacityAttr =
    firstFill?.fillColorGradient && (firstFill.fillOpacity ?? 1) < 1
      ? num(firstFill.fillOpacity ?? 1)
      : undefined;

  let strokeColor: string | undefined;
  let strokeOpacityAttr: string | undefined;
  if (firstStroke?.strokeColorGradient) {
    const gradId = `stroke-grad-${shape.id}`;
    defsInner += svgGradient(firstStroke.strokeColorGradient, gradFrame, gradId, ctx.renderer);
    strokeColor = `url(#${gradId})`;
    if ((firstStroke.strokeOpacity ?? 1) < 1)
      strokeOpacityAttr = num(firstStroke.strokeOpacity ?? 1);
  } else if (firstStroke?.strokeColor && !(ctx.compact && firstStroke.strokeOpacity === 0)) {
    strokeColor = hexOpacityToCss(firstStroke.strokeColor, firstStroke.strokeOpacity);
  }

  const strokeWidthAttr =
    firstStroke?.strokeWidth && !(ctx.compact && (!strokeColor || firstStroke.strokeWidth === 1))
      ? n(firstStroke.strokeWidth)
      : undefined;

  let markerStartAttr: string | undefined;
  let markerEndAttr: string | undefined;
  let linecap: string | undefined;

  if (firstStroke) {
    const { strokeCapStart, strokeCapEnd } = firstStroke;
    // A marker has its own coordinate system: a page-space gradient would
    // not land on it, so an arrow tip takes the gradient's last stop.
    const lastStop = firstStroke.strokeColorGradient?.stops.at(-1);
    const markerColor = lastStop
      ? hexOpacityToCss(lastStop.color, lastStop.opacity)
      : (strokeColor ?? 'black');

    const linecapCap = strokeCapStart ?? strokeCapEnd;
    if (linecapCap === 'round' || linecapCap === 'square') {
      linecap = linecapCap;
    }

    if (strokeCapStart && strokeCapStart !== 'round' && strokeCapStart !== 'square') {
      const markerId = `marker-${shape.id}-start`;
      const markerDef = buildMarkerDef(strokeCapStart, markerColor, markerId);
      if (markerDef) {
        defsInner += markerDef;
        markerStartAttr = `url(#${markerId})`;
      }
    }

    if (strokeCapEnd && strokeCapEnd !== 'round' && strokeCapEnd !== 'square') {
      const markerId = `marker-${shape.id}-end`;
      const markerDef = buildMarkerDef(strokeCapEnd, markerColor, markerId);
      if (markerDef) {
        defsInner += markerDef;
        markerEndAttr = `url(#${markerId})`;
      }
    }
  }

  const pathStyleParts: string[] = [];
  if (linecap) pathStyleParts.push(`stroke-linecap:${linecap}`);
  if (markerStartAttr) pathStyleParts.push(`marker-start:${markerStartAttr}`);
  if (markerEndAttr) pathStyleParts.push(`marker-end:${markerEndAttr}`);
  const pathStyle = pathStyleParts.length ? pathStyleParts.join(';') : undefined;

  // an imported SVG's fill-rule (evenodd: the holes of an icon) and clip-rule
  const svgAttrs =
    ((shape as unknown as Record<string, unknown>).svgAttrs as
      | Record<string, string>
      | undefined) ?? {};

  const pathEl = tag('path', {
    d: compactD ?? pathContentToD(shape.content),
    fill: fillAttr,
    'fill-opacity': fillOpacityAttr,
    'fill-rule': svgAttrs['fillRule'],
    'clip-rule': svgAttrs['clipRule'],
    stroke: strokeColor,
    'stroke-opacity': strokeOpacityAttr,
    'stroke-width': strokeWidthAttr,
    style: pathStyle,
  });

  // Use the (possibly inflated) box for positioning so left/top/width/height
  // match the svg viewport that gets painted. The path's `d` is unchanged and
  // its absolute page coordinates still land at the same visual position
  // because the viewBox is shifted by the same amount.
  const effectiveShape = {
    ...shape,
    x: svgX,
    y: svgY,
    width: svgWidth,
    height: svgHeight,
    // `shapeBox` reads selrect first for paths, so it must carry the box too.
    selrect: { ...shape.selrect, x: svgX, y: svgY, width: svgWidth, height: svgHeight },
  };
  const posStyle = resolvePositionOutput(effectiveShape, ctx);

  // Path coordinates in `content` are already in page-absolute space — rotation
  // and matrix are baked into the path data, so the shape's own matrix is not
  // applied (it would double-transform). Inside a transformed container only
  // its counter-transform is.
  const baseNoTransform = mergeStyles(
    combinedTransformStyle(shape, ctx, IDENTITY_MATRIX),
    opacityToStyle(shape.opacity),
    blendModeToStyle(shape.blendMode),
    hiddenToStyle(shape.hidden),
    blurToStyle(shape.blur),
    radiusToStyle(shape),
    shadowsToStyle(shape.shadow),
  );

  // The svg presentation attribute `overflow="visible"` is overridden by the
  // UA stylesheet `svg:not(:root) { overflow: hidden }` (presentation attrs
  // have specificity 0). Setting it inline ensures stroke/marker painted
  // beyond the viewport (e.g. an arrowhead extending past the path endpoint)
  // stay visible.
  // An absolute flex child is placed by its parent from the raw selrect, so
  // the padding added to a zero-width/height line has to be undone here.
  const padShift =
    ctx._parentIsLayout && shape.layoutItemAbsolute
      ? mergeStyles(
          inflateX ? decl.marginLeft(-inflateX) : '',
          inflateY ? decl.marginTop(-inflateY) : '',
        )
      : '';
  const style = mergeStyles(posStyle, baseNoTransform, decl.overflow('visible'), padShift);

  const defs = defsInner ? tag('defs', {}, defsInner) : '';

  return tag(
    'svg',
    {
      'data-id': shape.id,
      'data-type': shape.type,
      ...svgSizeAttrs(ctx, style, n(svgWidth), n(svgHeight)),
      viewBox: `${n(svgX - ox)} ${n(svgY - oy)} ${n(svgWidth)} ${n(svgHeight)}`,
      // inline `overflow: visible` (below) is what applies; inline svg in
      // HTML needs no xmlns
      overflow: ctx.compact ? undefined : 'visible',
      xmlns: ctx.compact ? undefined : 'http://www.w3.org/2000/svg',
      style: style || undefined,
    },
    defs + pathEl,
  );
}
