import type { CircleShape, GeomMatrix, GroupShape, PathShape, Shape } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { tag } from '../utils/html';
import { decl } from '../decl';
import { mergeStyles } from '../utils/style';
import {
  combinedTransformStyle,
  ownParentTransform,
  resolvePositionOutput,
} from '../visual/position';
import { IDENTITY_MATRIX } from '../utils/transform';
import { baseStylesNoTransform } from '../visual/base';
import { hexOpacityToCss } from '../utils/color';
import { num } from '../utils/css';
import { renderShape } from './dispatch';
import { svgSizeAttrs, vectorContainerSvg } from './vector-svg';
import { shapeBox } from '../utils/geometry';
import { compactPathD, pathContentToD, svgNum } from '../utils/path-content';
import { svgGradient } from '../utils/svg-gradient';

function isSvgOnlyGroup(children: Shape[]): boolean {
  const visible = children.filter((c) => !c.hidden);
  if (visible.length === 0) return false;
  const hasAbsoluteCoordPath = visible.some((c) => c.type === 'path' && c.x == null);
  if (!hasAbsoluteCoordPath) return false;
  return visible.every((c) => c.type === 'path' || c.type === 'circle');
}

/**
 * Where an svg-drawn group's elements are drawn from: page coordinates
 * (read mode), or the group's own box with rounded numbers (code export).
 */
interface Frame {
  ox: number;
  oy: number;
  n: (v: number) => string;
  /** The renderer gradients are drawn by (`ConverterContext.renderer`). */
  renderer?: ConverterContext['renderer'];
  /** Path data per path id, already shifted (code export). */
  d?: Map<string, string>;
}

const PAGE: Frame = { ox: 0, oy: 0, n: String };

/** The gradient frame of `shape`, moved by the frame's origin. */
function gradFrame(shape: Shape, f: Frame) {
  if (f.ox === 0 && f.oy === 0) return shape;
  const b = shapeBox(shape);
  return {
    selrect: { ...b, x: b.x - f.ox, y: b.y - f.oy },
    transform: shape.transform,
  } as Parameters<typeof svgGradient>[1];
}

/** A path of an svg-drawn group: its `<path>` and the gradients it paints with. */
function renderPathElement(shape: PathShape, f: Frame = PAGE): { el: string; defs: string } {
  const fills = shape.fills ?? [];
  const strokes = shape.strokes ?? [];
  const firstFill = fills[0];
  const firstStroke = strokes[0];
  let defs = '';

  let fillAttr = 'none';
  let fillOpacityAttr: string | undefined;
  if (firstFill?.fillColorGradient) {
    const id = `fill-grad-${shape.id}`;
    defs += svgGradient(firstFill.fillColorGradient, gradFrame(shape, f), id, f.renderer);
    fillAttr = `url(#${id})`;
    if ((firstFill.fillOpacity ?? 1) < 1) fillOpacityAttr = num(firstFill.fillOpacity ?? 1);
  } else if (firstFill?.fillColor) {
    fillAttr = hexOpacityToCss(firstFill.fillColor, firstFill.fillOpacity ?? 1);
  }

  let strokeAttr: string | undefined;
  let strokeOpacityAttr: string | undefined;
  if (firstStroke?.strokeColorGradient) {
    const id = `stroke-grad-${shape.id}`;
    defs += svgGradient(firstStroke.strokeColorGradient, gradFrame(shape, f), id, f.renderer);
    strokeAttr = `url(#${id})`;
    if ((firstStroke.strokeOpacity ?? 1) < 1)
      strokeOpacityAttr = num(firstStroke.strokeOpacity ?? 1);
  } else if (firstStroke?.strokeColor) {
    strokeAttr = hexOpacityToCss(firstStroke.strokeColor, firstStroke.strokeOpacity ?? 1);
  }

  const strokeWidthAttr = firstStroke?.strokeWidth ? f.n(firstStroke.strokeWidth) : undefined;

  const svgAttrs =
    ((shape as unknown as Record<string, unknown>).svgAttrs as
      | Record<string, string>
      | undefined) ?? {};

  const el = tag('path', {
    d: f.d?.get(shape.id) ?? pathContentToD(shape.content),
    fill: fillAttr,
    'fill-opacity': fillOpacityAttr,
    stroke: strokeAttr,
    'stroke-opacity': strokeOpacityAttr,
    'stroke-width': strokeWidthAttr,
    'fill-rule': svgAttrs['fillRule'],
    'clip-rule': svgAttrs['clipRule'],
  });
  return { el, defs };
}

function renderCircleElement(shape: CircleShape, f: Frame = PAGE): string {
  const fills = shape.fills ?? [];
  const strokes = shape.strokes ?? [];
  const firstFill = fills[0];
  const firstStroke = strokes[0];

  const fillAttr = firstFill?.fillColor
    ? hexOpacityToCss(firstFill.fillColor, firstFill.fillOpacity ?? 1)
    : 'none';

  const strokeAttr = firstStroke?.strokeColor
    ? hexOpacityToCss(firstStroke.strokeColor, firstStroke.strokeOpacity ?? 1)
    : undefined;

  const strokeWidthAttr =
    firstStroke?.strokeWidth != null ? String(firstStroke.strokeWidth) : undefined;

  const cx = shape.x + shape.width / 2 - f.ox;
  const cy = shape.y + shape.height / 2 - f.oy;
  let rx = shape.width / 2;
  let ry = shape.height / 2;

  if (firstStroke?.strokeWidth) {
    const half = firstStroke.strokeWidth / 2;
    if (firstStroke.strokeAlignment === 'inner') {
      rx -= half;
      ry -= half;
    } else if (firstStroke.strokeAlignment === 'outer') {
      rx += half;
      ry += half;
    }
  }

  if (f.n(rx) === f.n(ry)) {
    return tag('circle', {
      cx: f.n(cx),
      cy: f.n(cy),
      r: f.n(rx),
      fill: fillAttr,
      stroke: strokeAttr,
      'stroke-width': strokeWidthAttr,
    });
  }
  return tag('ellipse', {
    cx: f.n(cx),
    cy: f.n(cy),
    rx: f.n(rx),
    ry: f.n(ry),
    fill: fillAttr,
    stroke: strokeAttr,
    'stroke-width': strokeWidthAttr,
  });
}

function renderGroupAsSvg(shape: GroupShape, children: Shape[], ctx: ConverterContext): string {
  const vx = shape.x;
  const vy = shape.y;
  const vw = shape.width;
  const vh = shape.height;

  // The paths inside are drawn in world coordinates: no own transform, only
  // the counter-transform of a transformed parent.
  const base = mergeStyles(
    baseStylesNoTransform(shape, ctx),
    combinedTransformStyle(shape, ctx, IDENTITY_MATRIX),
  );
  const posStyle = resolvePositionOutput(shape, ctx);

  // A group never clips in Penpot: a stroke on its box edge (a menu icon's
  // top line) paints past it. The UA `svg:not(:root) { overflow: hidden }`
  // would cut it, so overflow is set inline.
  const style = mergeStyles(posStyle, base, decl.overflow('visible'));

  // Code export (what vectorContainerSvg refused, e.g. a dashed stroke):
  // still the group's own box and rounded numbers, unless some path data
  // can't be shifted.
  const visible = children.filter((c) => !c.hidden);
  let f: Frame = { ...PAGE, renderer: ctx.renderer };
  if (ctx.compact) {
    const d = new Map<string, string>();
    let allShifted = true;
    for (const c of visible) {
      if (c.type !== 'path') continue;
      const shifted = compactPathD(c.content, vx, vy);
      if (shifted === null) {
        allShifted = false;
        break;
      }
      d.set(c.id, shifted);
    }
    if (allShifted) f = { ox: vx, oy: vy, n: svgNum, d, renderer: ctx.renderer };
  }

  let defs = '';
  const inner = visible
    .map((c) => {
      if (c.type === 'path') {
        const p = renderPathElement(c as PathShape, f);
        defs += p.defs;
        return p.el;
      }
      if (c.type === 'circle') return renderCircleElement(c as CircleShape, f);
      return '';
    })
    .filter(Boolean)
    .join('');

  return tag(
    'svg',
    {
      'data-id': shape.id,
      'data-type': shape.type,
      ...svgSizeAttrs(ctx, style, f.n(vw), f.n(vh)),
      viewBox: `${f.n(vx - f.ox)} ${f.n(vy - f.oy)} ${f.n(vw)} ${f.n(vh)}`,
      xmlns: ctx.compact ? undefined : 'http://www.w3.org/2000/svg',
      fill: 'none',
      style: style || undefined,
    },
    (defs ? tag('defs', {}, defs) : '') + inner,
  );
}

export function renderGroup(
  shape: GroupShape,
  children: Shape[],
  objects: Record<string, Shape>,
  ctx: ConverterContext,
): string {
  const asSvg = vectorContainerSvg(shape, children, objects, ctx);
  if (asSvg !== null) return asSvg;
  // a masked group is never one svg: its mask is not painted, it clips
  if (ctx.svgGroups !== false && !shape.maskedGroup && isSvgOnlyGroup(children)) {
    return renderGroupAsSvg(shape, children, ctx);
  }

  // Like a board: a rotated group draws rotated and lays its children out in
  // its unrotated frame.
  const base = mergeStyles(baseStylesNoTransform(shape, ctx), combinedTransformStyle(shape, ctx));
  const posStyle = resolvePositionOutput(shape, ctx);
  const mask = shape.maskedGroup ? children[0] : undefined;
  const maskStyle = shape.maskedGroup
    ? `overflow: hidden;${mask ? maskClip(mask, shape, shapeBox(shape)) : ''}`
    : '';

  // Group children render with position: absolute offset by the group's x/y.
  // When the group itself is a flex/grid child, resolvePositionOutput emits no
  // CSS position (only layout-item sizing), leaving the div position: static —
  // absolute children would escape to the nearest positioned ancestor. Add
  // position: relative so the group becomes their containing block.
  const needsContainingBlock = ctx._parentIsLayout && children.length > 0;
  const extraPositionStyle = needsContainingBlock ? 'position: relative;' : '';

  const style = mergeStyles(posStyle, extraPositionStyle, base, maskStyle);

  const childCtx: ConverterContext = {
    ...ctx,
    _isCanvasTopLevel: false,
    _forceRelative: false,
    _parentIsLayout: false,
    _parentIsLayoutAutoW: undefined,
    _parentIsLayoutAutoH: undefined,
    _parentLayoutItemStyles: undefined,
    _layoutFlowItem: undefined,
    _offsetX: shapeBox(shape).x,
    _offsetY: shapeBox(shape).y,
    _parentTransform: ownParentTransform(shape),
  };
  // the mask shapes the group; Penpot does not paint it
  const inner = children
    .map((child) => {
      const html = renderShape(child, objects, childCtx);
      return child === mask ? hideRoot(html) : html;
    })
    .join('');

  return tag(
    ctx.tagOverride?.(shape) ?? 'div',
    { 'data-id': shape.id, 'data-type': shape.type, style: style || undefined },
    inner,
  );
}

/**
 * A masked group shows its other children through its first one (Penpot
 * draws the mask into an SVG mask by its alpha, `ui/shapes/mask.cljs`). The
 * group has the mask's geometry (box and rotation) and lays its children out
 * in its own unrotated frame, so `overflow: hidden` already clips to the
 * mask's box; this adds the mask's outline in that frame when it is not a
 * plain rectangle (radius, ellipse, path, boolean). A mask with no visible
 * paint hides everything; partial alpha (translucent, gradient, image, text
 * masks) is not reproduced: clipped to the outline.
 */
function maskClip(
  mask: Shape,
  group: Shape,
  box: { x: number; y: number; width: number; height: number },
): string {
  if (!paintsSomething(mask)) return ' clip-path: inset(50%);';
  const groupRotated = !isIdentity(group.transform);
  // the mask in the group's frame: unrotated when they share the rotation
  const aligned = sameMatrix(mask.transform, group.transform);
  if (mask.type === 'path' || mask.type === 'bool') {
    // page-space data: only an unrotated group's frame is the page's
    if (groupRotated) return '';
    const d = compactPathD(mask.content, box.x, box.y);
    return d ? ` clip-path: path('${d}');` : '';
  }
  if (mask.type !== 'rect' && mask.type !== 'circle') return '';
  if (!aligned) {
    if (groupRotated || mask.points?.length !== 4) return '';
    const pts = mask.points.map((p) => `${svgNum(p.x - box.x)}px ${svgNum(p.y - box.y)}px`);
    return ` clip-path: polygon(${pts.join(', ')});`;
  }
  if (mask.type === 'circle') return ' clip-path: ellipse(50% 50% at 50% 50%);';
  const r = [mask.r1, mask.r2, mask.r3, mask.r4].map((v) => v ?? 0);
  if (r.some((v) => v > 0))
    return ` clip-path: inset(0 round ${r.map((v) => `${svgNum(v)}px`).join(' ')});`;
  return '';
}

type M = GeomMatrix;

/** The linear parts agree (the translation is the layers' position). */
function sameMatrix(a: M | undefined | null, b: M | undefined | null): boolean {
  const x = a ?? IDENTITY_MATRIX;
  const y = b ?? IDENTITY_MATRIX;
  return (['a', 'b', 'c', 'd'] as const).every((k) => Math.abs(x[k] - y[k]) < 1e-6);
}

function isIdentity(m: M | undefined | null): boolean {
  return sameMatrix(m, IDENTITY_MATRIX);
}

/** Whether the mask shows anything at all (its alpha is not zero everywhere). */
function paintsSomething(mask: Shape): boolean {
  if ((mask.opacity ?? 1) === 0) return false;
  if (
    mask.type === 'group' ||
    mask.type === 'frame' ||
    mask.type === 'text' ||
    mask.type === 'image'
  )
    return true;
  const fills = (mask.fills ?? []) as Array<{ fillOpacity?: number; hidden?: boolean }>;
  const strokes = (mask.strokes ?? []) as Array<{
    strokeOpacity?: number;
    strokeWidth?: number;
    hidden?: boolean;
  }>;
  return (
    fills.some((f) => !f.hidden && (f.fillOpacity ?? 1) > 0) ||
    strokes.some((st) => !st.hidden && (st.strokeOpacity ?? 1) > 0 && (st.strokeWidth ?? 1) > 0)
  );
}

/** The element's own paint hidden (`visibility: hidden` on its root tag); its box stays. */
function hideRoot(html: string): string {
  const m = /^<([a-zA-Z][\w-]*)([^>]*)>/.exec(html);
  if (!m) return html;
  const attrs = m[2]!;
  const withStyle = /\sstyle="/.test(attrs)
    ? attrs.replace(/\sstyle="([^"]*)"/, (_, st: string) => {
        const t = st.trim();
        return ` style="${t}${t && !t.endsWith(';') ? ';' : ''} visibility: hidden;"`;
      })
    : `${attrs} style="visibility: hidden;"`;
  return `<${m[1]}${withStyle}>${html.slice(m[0].length)}`;
}
