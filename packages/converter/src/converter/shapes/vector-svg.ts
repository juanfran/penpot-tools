/**
 * Compact (code-export) SVG for vector content — `ctx.compact` only.
 *
 * A board or group whose visible content is only vectors (paths, bools,
 * circles, rects, through paint-less nested groups/boards) — an icon — is
 * drawn as ONE `<svg viewBox="0 0 w h">` with every element in the
 * container's own coordinates, numbers rounded by `svgNum`. Read-mode HTML
 * would otherwise nest a div per layer and one page-coordinate `<svg>` per
 * path (`viewBox="2575 -8164 …"`, 16-digit floats).
 *
 * What the per-layer render would draw differently (masks, shadows / blur /
 * blend on a vector, image fills, marker caps, dashed strokes, rotated
 * rects / circles, a clipping nested board its content overflows,
 * token-coloured rects / circles) makes it return null and the caller
 * renders the layers one by one as before.
 *
 * Not exact, as in read mode: a path / bool's `inner` / `outer` stroke is
 * drawn centred on the outline (SVG has no stroke alignment; the per-layer
 * render does the same). Rects and circles do honour it, by insetting /
 * outsetting their outline by half the stroke width.
 */
import type { Fill, Shape, Stroke } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { tag } from '../utils/html';
import { mergeStyles } from '../utils/style';
import { decl } from '../decl';
import { baseStylesNoTransform } from '../visual/base';
import { combinedTransformStyle, resolvePositionOutput } from '../visual/position';
import { IDENTITY_MATRIX, isIdentityMatrix } from '../utils/transform';
import { hexOpacityToCss } from '../utils/color';
import { num } from '../utils/css';
import { shapeBox, type ShapeBox } from '../utils/geometry';
import { compactPathD, svgNum } from '../utils/path-content';
import { svgGradient } from '../utils/svg-gradient';
import { getChildren } from '../tree';

type Attrs = Record<string, string | undefined>;

interface Origin {
  ox: number;
  oy: number;
  /** The renderer gradients are drawn by (`ConverterContext.renderer`). */
  renderer?: ConverterContext['renderer'];
}

/** The container drawn as one `<svg>`, or null when it isn't a pure vector container. */
export function vectorContainerSvg(
  shape: Shape,
  children: Shape[],
  objects: Record<string, Shape>,
  ctx: ConverterContext,
): string | null {
  if (!ctx.compact) return null;
  if (shape.type !== 'frame' && shape.type !== 'group') return null;
  if (shape.type === 'frame' && shape.parentId === shape.id) return null;
  if (ctx.tagOverride?.(shape)) return null;
  // A board with its own fill / stroke / shadow is a box (a button, a
  // badge), not an icon: it stays a div around its vectors.
  if (!isBareContainer(shape)) return null;

  const box = shapeBox(shape);
  const origin: Origin = { ox: box.x, oy: box.y, renderer: ctx.renderer };
  const out = { defs: '', count: 0 };
  const inner = drawChildren(children, objects, origin, out);
  if (inner === null || out.count === 0) return null;

  const clips = shape.type === 'frame' && shape.clipContent !== false && !shape.showContent;
  const style = mergeStyles(
    resolvePositionOutput(shape, ctx),
    // content is in world coordinates: only a transformed parent's
    // counter-transform applies (as for paths)
    baseStylesNoTransform(shape, ctx),
    combinedTransformStyle(shape, ctx, IDENTITY_MATRIX),
    // svg clips to its box by default, like a clipping board
    clips ? '' : decl.overflow('visible'),
  );
  return tag(
    'svg',
    {
      'data-id': shape.id,
      'data-type': shape.type,
      ...svgSizeAttrs(ctx, style, svgNum(box.width), svgNum(box.height)),
      viewBox: `0 0 ${svgNum(box.width)} ${svgNum(box.height)}`,
      fill: 'none',
      style: style || undefined,
    },
    (out.defs ? tag('defs', {}, out.defs) : '') + inner,
  );
}

/**
 * The svg's `width` / `height` attributes, or none in code export when its
 * style already fixes both in px — the attributes then size nothing. Kept on
 * a flex item that may shrink: its min-content floor comes from them.
 */
export function svgSizeAttrs(
  ctx: ConverterContext,
  style: string,
  width: string,
  height: string,
): { width?: string; height?: string } {
  const fixed =
    ctx.compact &&
    PX_WIDTH_RE.test(style) &&
    PX_HEIGHT_RE.test(style) &&
    (!ctx._parentIsLayout || /flex-shrink:\s*0\b/.test(style));
  return fixed ? {} : { width, height };
}

const PX_WIDTH_RE = /(^|[\s;])width:\s*-?[\d.]+px/;
const PX_HEIGHT_RE = /(^|[\s;])height:\s*-?[\d.]+px/;

/** Shared fill/stroke attrs (and gradient defs) for a vector drawn in compact svg. */
export function vectorPaint(
  s: Shape,
  origin: Origin,
): { attrs: Attrs; defs: string; stroked: boolean } | null {
  const fills: Fill[] = s.fills ?? [];
  const strokes: Stroke[] = s.strokes ?? [];
  if (fills.length > 1 || strokes.length > 1) return null;
  const attrs: Attrs = {};
  let defs = '';
  const box = shapeBox(s);
  const frame = {
    selrect: { x: box.x - origin.ox, y: box.y - origin.oy, width: box.width, height: box.height },
    transform: s.transform,
  } as Parameters<typeof svgGradient>[1];

  const f = fills[0];
  if (f) {
    if (f.fillImage) return null;
    if (f.fillColorGradient) {
      const id = `fill-grad-${s.id}`;
      defs += svgGradient(f.fillColorGradient, frame, id, origin.renderer);
      attrs['fill'] = `url(#${id})`;
      if ((f.fillOpacity ?? 1) < 1) attrs['fill-opacity'] = num(f.fillOpacity ?? 1);
    } else if (f.fillColor && (f.fillOpacity ?? 1) > 0) {
      attrs['fill'] = hexOpacityToCss(f.fillColor, f.fillOpacity);
    }
  }

  const st = strokes[0];
  let stroked = false;
  if (st && (st.strokeWidth ?? 1) > 0 && (st.strokeOpacity ?? 1) > 0) {
    if (st.strokeImage) return null;
    if (st.strokeStyle && st.strokeStyle !== 'solid') return null;
    for (const cap of [st.strokeCapStart, st.strokeCapEnd]) {
      if (cap && cap !== 'round' && cap !== 'square') return null;
    }
    if (st.strokeColorGradient) {
      const id = `stroke-grad-${s.id}`;
      defs += svgGradient(st.strokeColorGradient, frame, id, origin.renderer);
      attrs['stroke'] = `url(#${id})`;
      if ((st.strokeOpacity ?? 1) < 1) attrs['stroke-opacity'] = num(st.strokeOpacity ?? 1);
    } else if (st.strokeColor) {
      attrs['stroke'] = hexOpacityToCss(st.strokeColor, st.strokeOpacity);
    } else {
      return null;
    }
    const w = st.strokeWidth ?? 1;
    if (w !== 1) attrs['stroke-width'] = svgNum(w);
    const cap = st.strokeCapStart ?? st.strokeCapEnd;
    if (cap) attrs['stroke-linecap'] = cap;
    stroked = true;
  }
  if (s.opacity !== undefined && s.opacity < 1) attrs['opacity'] = num(s.opacity);
  return { attrs, defs, stroked };
}

function drawChildren(
  children: Shape[],
  objects: Record<string, Shape>,
  origin: Origin,
  out: { defs: string; count: number },
): string | null {
  let html = '';
  for (const c of children) {
    if (c.hidden) continue;
    const el = drawShape(c, objects, origin, out);
    if (el === null) return null;
    html += el;
  }
  return html;
}

function drawShape(
  s: Shape,
  objects: Record<string, Shape>,
  origin: Origin,
  out: { defs: string; count: number },
): string | null {
  if (hasVisibleShadow(s) || hasVisibleBlur(s)) return null;
  if (s.blendMode && s.blendMode !== 'normal') return null;

  if (s.type === 'group' || s.type === 'frame') {
    if (!isBareContainer(s)) return null;
    if (s.opacity !== undefined && s.opacity !== 1) return null;
    const kids = getChildren(s, objects);
    if (
      s.type === 'frame' &&
      s.clipContent !== false &&
      !s.showContent &&
      !contentFits(kids, objects, shapeBox(s))
    ) {
      return null;
    }
    return drawChildren(kids, objects, origin, out);
  }

  if (s.type === 'path' || s.type === 'bool') {
    const d = compactPathD(s.content, origin.ox, origin.oy);
    if (d === null) return null;
    const paint = vectorPaint(s, origin);
    if (!paint) return null;
    out.defs += paint.defs;
    out.count++;
    const svgAttrs =
      ((s as unknown as Record<string, unknown>)['svgAttrs'] as
        | Record<string, string>
        | undefined) ?? {};
    return tag('path', {
      d,
      ...paint.attrs,
      'fill-rule': svgAttrs['fillRule'],
      'clip-rule': svgAttrs['clipRule'],
    });
  }

  if (s.type === 'rect' || s.type === 'circle') {
    if (s.transform && !isIdentityMatrix(s.transform)) return null;
    // a token colour would be lost in a presentation attribute
    if (s.appliedTokens?.fill || s.appliedTokens?.strokeColor) return null;
    if (s.type === 'rect' && !hasPaint(s)) return ''; // draws nothing
    const paint = vectorPaint(s, origin);
    if (!paint) return null;
    out.defs += paint.defs;
    out.count++;
    const b = shapeBox(s);
    // Penpot strokes inner/outer; svg strokes straddle the outline
    const st = (s.strokes ?? [])[0];
    const half = paint.stroked ? (st?.strokeWidth ?? 1) / 2 : 0;
    const align = st?.strokeAlignment ?? 'center';
    const grow = align === 'inner' ? -half : align === 'outer' ? half : 0;
    if (s.type === 'circle') {
      const rx = b.width / 2 + grow;
      const ry = b.height / 2 + grow;
      const center = {
        cx: svgNum(b.x + b.width / 2 - origin.ox),
        cy: svgNum(b.y + b.height / 2 - origin.oy),
      };
      return svgNum(rx) === svgNum(ry)
        ? tag('circle', { ...center, r: svgNum(rx), ...paint.attrs })
        : tag('ellipse', { ...center, rx: svgNum(rx), ry: svgNum(ry), ...paint.attrs });
    }
    const r = s.r1 ?? 0;
    if ((s.r2 ?? r) !== r || (s.r3 ?? r) !== r || (s.r4 ?? r) !== r) return null;
    const rx = r > 0 ? Math.max(0, r + grow) : 0;
    return tag('rect', {
      x: svgNum(b.x - origin.ox - grow),
      y: svgNum(b.y - origin.oy - grow),
      width: svgNum(b.width + 2 * grow),
      height: svgNum(b.height + 2 * grow),
      rx: rx ? svgNum(rx) : undefined,
      ...paint.attrs,
    });
  }

  return null;
}

/** Container that adds nothing a flat list of its vectors would lose. */
function isBareContainer(s: Shape): boolean {
  // Penpot draws neither a group's own fill / stroke nor its transform: its
  // children are already in page coordinates, rotation included (a rotated
  // circle / rect child is refused on its own). Shadow / blur / opacity
  // are checked where they matter (nested: drawShape; top: CSS on the svg).
  if (s.type === 'group') return !s.maskedGroup;
  if (s.transform && !isIdentityMatrix(s.transform)) return false;
  const { layout, layoutType } = s as unknown as { layout?: string; layoutType?: string };
  if (layoutType || layout) return false;
  return !hasPaint(s);
}

function hasPaint(s: Shape): boolean {
  const fill = (s.fills ?? []).some(
    (f) => (f.fillColor && (f.fillOpacity ?? 1) > 0) || f.fillColorGradient || f.fillImage,
  );
  const stroke = (s.strokes ?? []).some(
    (st) => (st.strokeWidth ?? 1) > 0 && (st.strokeOpacity ?? 1) > 0,
  );
  return fill || stroke || hasVisibleShadow(s);
}

function hasVisibleShadow(s: Shape): boolean {
  return (s.shadow ?? []).some((x) => !x.hidden);
}

function hasVisibleBlur(s: Shape): boolean {
  return [s.blur, s.backgroundBlur].some((b) => !!b && !b.hidden && !!b.value);
}

/** Every visible descendant (stroke included) inside `box`, so clipping it changes nothing. */
function contentFits(kids: Shape[], objects: Record<string, Shape>, box: ShapeBox): boolean {
  const eps = 0.01;
  for (const k of kids) {
    if (k.hidden) continue;
    if (k.type === 'group' || k.type === 'frame') {
      if (!contentFits(getChildren(k, objects), objects, box)) return false;
      continue;
    }
    const b = shapeBox(k);
    const pad = Math.max(0, ...(k.strokes ?? []).map((st) => st.strokeWidth ?? 1));
    if (
      b.x - pad < box.x - eps ||
      b.y - pad < box.y - eps ||
      b.x + b.width + pad > box.x + box.width + eps ||
      b.y + b.height + pad > box.y + box.height + eps
    ) {
      return false;
    }
  }
  return true;
}
