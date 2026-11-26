import { determinant, identity, multiply, scale, translate } from '../matrix.ts';
import { parsePathData } from '../path/parse.ts';
import { transformPathContent } from '../path/transform.ts';
import type { PathSegment } from '../path/types.ts';
import {
  computeShapeGeometry,
  geometryFromMatrix,
  groupGeometry,
  pathGeometry,
  type PathGeometry,
  type ShapeGeometry,
} from '../shape-geometry.ts';
import type { Matrix, Rect } from '../types.ts';
import { parseCssColor, parsePaint, type RgbaColor } from './color.ts';
import { matchRules, parseStyleAttr, parseStylesheet, type CssRule } from './style.ts';
import { parseTransformAttr } from './transform-attr.ts';
import { findElement, parseXml, stripPrefix, textContent, type XmlElement } from './xml.ts';

// ---------------------------------------------------------------------------
// Public types: shape SPECS. Plain data, no ids; another package turns them
// into Penpot shapes. Field names follow Penpot's JSON (camelCase).
// ---------------------------------------------------------------------------

export interface SpecFill {
  fillColor: string;
  fillOpacity: number;
}

export interface SpecStroke {
  strokeColor: string;
  strokeOpacity: number;
  strokeWidth: number;
  /** SVG strokes straddle the outline. */
  strokeAlignment: 'center';
  strokeStyle: 'solid' | 'dashed';
  strokeCapStart?: 'round' | 'square';
  strokeCapEnd?: 'round' | 'square';
}

/** Penpot keeps these SVG-only attributes under `svgAttrs` (read by both renderers). */
export interface SpecSvgAttrs {
  fillRule?: 'evenodd';
  strokeLinejoin?: 'round' | 'bevel';
}

interface SpecCommon {
  name: string;
  fills: SpecFill[];
  strokes: SpecStroke[];
  opacity?: number;
  hidden?: boolean;
  blendMode?: string;
  svgAttrs?: SpecSvgAttrs;
}

export interface GroupSpec extends SpecCommon {
  kind: 'group';
  geometry: ShapeGeometry;
  children: ShapeSpec[];
}

export interface RectSpec extends SpecCommon {
  kind: 'rect';
  geometry: ShapeGeometry;
  /** Same radius on the four corners (r1..r4), already scaled to the target space. */
  radius?: number;
}

export interface CircleSpec extends SpecCommon {
  kind: 'circle';
  geometry: ShapeGeometry;
}

export interface PathSpec extends SpecCommon {
  kind: 'path';
  geometry: PathGeometry;
  /** Absolute segments in target (page) coordinates. */
  content: PathSegment[];
}

export type ShapeSpec = GroupSpec | RectSpec | CircleSpec | PathSpec;

export interface TargetBox {
  x: number;
  y: number;
  /** Defaults to the SVG's intrinsic size (width/height attributes, else the viewBox). */
  width?: number;
  height?: number;
}

export interface SvgToSpecsOptions {
  /** Colour `currentColor` resolves to (the CSS `color` initial value). Default `#000000`. */
  currentColor?: string;
  /** Name of the root group. Default: the svg's id/label, else `'svg'`. */
  name?: string;
  /** Overrides the root's `preserveAspectRatio`. */
  preserveAspectRatio?: string;
}

export interface SvgToSpecsResult {
  /** A group holding everything. Its geometry is the union of its children (Penpot group semantics). */
  root: GroupSpec;
  /** `root.children`, for callers that don't want the wrapper. */
  specs: ShapeSpec[];
  /** The target box actually used (e.g. to create a frame that clips like the SVG viewport). */
  viewport: ShapeGeometry;
  /** viewBox (user space) → target space. */
  matrix: Matrix;
  /** Everything that could not be represented exactly. Never silently dropped. */
  warnings: string[];
}

// ---------------------------------------------------------------------------

const INHERITED = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-miterlimit',
  'color',
  'visibility',
  'marker-start',
  'marker-mid',
  'marker-end',
] as const;

const OWN = [
  'opacity',
  'display',
  'mix-blend-mode',
  'clip-path',
  'mask',
  'filter',
  'vector-effect',
] as const;

const PRESENTATION = new Set<string>([...INHERITED, ...OWN, 'marker']);

type Inherited = Record<(typeof INHERITED)[number], string>;

const INITIAL: Inherited = {
  fill: 'black',
  'fill-opacity': '1',
  'fill-rule': 'nonzero',
  stroke: 'none',
  'stroke-width': '1',
  'stroke-opacity': '1',
  'stroke-linecap': 'butt',
  'stroke-linejoin': 'miter',
  'stroke-dasharray': 'none',
  'stroke-miterlimit': '4',
  // Sentinel for "the caller's currentColor" (CSS `color` initial value).
  color: 'currentcolor',
  visibility: 'visible',
  'marker-start': 'none',
  'marker-mid': 'none',
  'marker-end': 'none',
};

const BLEND_MODES = new Set([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);

/** Elements that are resources or metadata: not rendered where they appear. */
const NON_RENDERED = new Set([
  'defs',
  'title',
  'desc',
  'metadata',
  'style',
  'symbol',
  'linearGradient',
  'radialGradient',
  'pattern',
  'clipPath',
  'mask',
  'filter',
  'marker',
  'script',
  'namedview',
]);

const UNSUPPORTED_RENDERED = new Set([
  'text',
  'image',
  'use',
  'foreignObject',
  'textPath',
  'tspan',
]);

interface Ctx {
  warnings: Set<string>;
  rules: CssRule[];
  ids: Map<string, XmlElement>;
  /** Current viewport size in user units, for percentages. */
  vw: number;
  vh: number;
  defaultColor: RgbaColor;
}

const UNIT: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
  em: 16,
  rem: 16,
  ex: 8,
};

function parseLength(v: string | undefined, ref: number, ctx: Ctx | null): number | null {
  if (v == null) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(%|[a-zA-Z]+)?\s*$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]?.toLowerCase();
  if (!unit) return n;
  if (unit === '%') return (n / 100) * ref;
  if (unit in UNIT) {
    if ((unit === 'em' || unit === 'ex' || unit === 'rem') && ctx)
      ctx.warnings.add(`svg: "${unit}" lengths assume a 16px font`);
    return n * UNIT[unit]!;
  }
  ctx?.warnings.add(`svg: unknown length unit "${unit}" read as px`);
  return n;
}

function num(v: string | undefined, fallback: number): number {
  const n = v == null ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function parseOpacity(v: string | undefined): number {
  if (v == null) return 1;
  const s = v.trim();
  const n = s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
  return Number.isFinite(n) ? clamp01(n) : 1;
}

function elementName(el: XmlElement): string {
  return (
    el.attrs['inkscape:label'] ?? el.attrs['sodipodi:label'] ?? el.attrs.id ?? stripPrefix(el.name)
  );
}

interface Computed {
  inherited: Inherited;
  own: Partial<Record<(typeof OWN)[number], string>>;
}

function computeStyle(el: XmlElement, parent: Inherited, ctx: Ctx): Computed {
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) if (PRESENTATION.has(k)) props[k] = v.trim();
  Object.assign(props, matchRules(ctx.rules, el), parseStyleAttr(el.attrs.style));
  if (props.marker && props.marker !== 'none') {
    props['marker-start'] ??= props.marker;
    props['marker-mid'] ??= props.marker;
    props['marker-end'] ??= props.marker;
  }
  const inherited = { ...parent };
  for (const k of INHERITED) {
    const v = props[k];
    if (v === undefined || v === 'inherit') continue;
    inherited[k] = v;
  }
  const own: Computed['own'] = {};
  for (const k of OWN) if (props[k] !== undefined && props[k] !== 'inherit') own[k] = props[k];
  return { inherited, own };
}

/** `currentColor` = the `color` property in effect; its initial value is the caller's colour. */
function currentColorOf(inh: Inherited, ctx: Ctx): RgbaColor {
  const c = inh.color.trim().toLowerCase();
  if (c === 'currentcolor') return ctx.defaultColor;
  const parsed = parseCssColor(inh.color);
  if (!parsed)
    ctx.warnings.add(
      `svg: invalid color "${inh.color}", currentColor falls back to ${ctx.defaultColor.hex}`,
    );
  return parsed ?? ctx.defaultColor;
}

function gradientFirstStop(
  el: XmlElement,
  ctx: Ctx,
  seen = new Set<XmlElement>(),
): RgbaColor | null {
  seen.add(el);
  const stops = el.children.filter(
    (c): c is XmlElement => c.type === 'element' && stripPrefix(c.name) === 'stop',
  );
  if (stops.length > 0) {
    const s = stops[0]!;
    const st = { ...s.attrs, ...parseStyleAttr(s.attrs.style) };
    const c = parseCssColor(st['stop-color'] ?? 'black');
    if (!c) return null;
    return { hex: c.hex, alpha: c.alpha * parseOpacity(st['stop-opacity']) };
  }
  // Gradients may inherit their stops through href.
  const href = (el.attrs.href ?? el.attrs['xlink:href'])?.replace(/^#/, '');
  const ref = href ? ctx.ids.get(href) : undefined;
  return ref && !seen.has(ref) ? gradientFirstStop(ref, ctx, seen) : null;
}

/** Resolve a paint to a solid colour, warning about anything approximated. */
function resolvePaint(
  value: string,
  opacity: number,
  inh: Inherited,
  ctx: Ctx,
  what: string,
): RgbaColor | null {
  const paint = parsePaint(value, currentColorOf(inh, ctx));
  switch (paint.kind) {
    case 'none':
      return null;
    case 'color':
      return { hex: paint.color.hex, alpha: clamp01(paint.color.alpha * opacity) };
    case 'invalid':
      ctx.warnings.add(`svg: invalid ${what} "${paint.value}" ignored`);
      return null;
    case 'url': {
      const ref = ctx.ids.get(paint.id);
      const tag = ref ? stripPrefix(ref.name) : null;
      if (tag === 'linearGradient' || tag === 'radialGradient') {
        const stop = gradientFirstStop(ref!, ctx);
        if (stop) {
          ctx.warnings.add(
            `svg: ${tag} "#${paint.id}" (${what}) approximated with its first stop colour ${stop.hex}`,
          );
          return { hex: stop.hex, alpha: clamp01(stop.alpha * opacity) };
        }
      }
      const fb = paint.fallback;
      if (fb && fb.kind === 'color') {
        ctx.warnings.add(`svg: ${what} url(#${paint.id}) not supported, used its fallback colour`);
        return { hex: fb.color.hex, alpha: clamp01(fb.color.alpha * opacity) };
      }
      ctx.warnings.add(
        ref
          ? `svg: ${tag} paint "#${paint.id}" (${what}) not supported, dropped`
          : `svg: ${what} references missing "#${paint.id}", dropped`,
      );
      return null;
    }
  }
}

interface Paints {
  fills: SpecFill[];
  strokes: SpecStroke[];
  svgAttrs?: SpecSvgAttrs;
}

function buildPaints(
  inh: Inherited,
  own: Computed['own'],
  ctm: Matrix,
  ctx: Ctx,
  opts: { allowFill: boolean; openPath: boolean },
): Paints {
  const fills: SpecFill[] = [];
  const strokes: SpecStroke[] = [];
  const svgAttrs: SpecSvgAttrs = {};
  if (opts.allowFill) {
    const fill = resolvePaint(inh.fill, parseOpacity(inh['fill-opacity']), inh, ctx, 'fill');
    if (fill) fills.push({ fillColor: fill.hex, fillOpacity: fill.alpha });
    if (fill && inh['fill-rule'] === 'evenodd') svgAttrs.fillRule = 'evenodd';
  }
  const stroke = resolvePaint(inh.stroke, parseOpacity(inh['stroke-opacity']), inh, ctx, 'stroke');
  if (stroke) {
    const nonScaling = own['vector-effect'] === 'non-scaling-stroke';
    const sx = Math.hypot(ctm.a, ctm.b);
    const sy = Math.hypot(ctm.c, ctm.d);
    if (!nonScaling && Math.abs(sx - sy) > 1e-6 * Math.max(sx, sy)) {
      ctx.warnings.add(
        'svg: stroke width under a non-uniform scale approximated with the average scale',
      );
    }
    const factor = nonScaling ? 1 : Math.sqrt(Math.abs(determinant(ctm)));
    const width =
      Math.max(
        0,
        parseLength(inh['stroke-width'], Math.hypot(ctx.vw, ctx.vh) / Math.SQRT2, ctx) ?? 1,
      ) * factor;
    if (width > 0) {
      const s: SpecStroke = {
        strokeColor: stroke.hex,
        strokeOpacity: stroke.alpha,
        strokeWidth: width,
        strokeAlignment: 'center',
        strokeStyle: 'solid',
      };
      const dash = inh['stroke-dasharray'].trim();
      if (dash && dash !== 'none' && !/^0(\s*,?\s*0)*$/.test(dash)) {
        s.strokeStyle = 'dashed';
        ctx.warnings.add(`svg: stroke-dasharray "${dash}" approximated as a dashed stroke`);
      }
      const cap = inh['stroke-linecap'].trim();
      if (cap === 'round' || cap === 'square') {
        // Penpot only stores caps on open paths; on closed outlines a cap has no visible effect.
        if (opts.openPath) {
          s.strokeCapStart = cap;
          s.strokeCapEnd = cap;
        }
      } else if (cap !== 'butt') {
        ctx.warnings.add(`svg: stroke-linecap "${cap}" ignored`);
      }
      const join = inh['stroke-linejoin'].trim();
      if (join === 'round' || join === 'bevel') svgAttrs.strokeLinejoin = join;
      else if (join !== 'miter')
        ctx.warnings.add(`svg: stroke-linejoin "${join}" not supported, using miter`);
      if (join === 'miter' && num(inh['stroke-miterlimit'], 4) !== 4) {
        ctx.warnings.add('svg: stroke-miterlimit ignored');
      }
      strokes.push(s);
    }
  }
  for (const m of ['marker-start', 'marker-mid', 'marker-end'] as const) {
    if (inh[m] && inh[m] !== 'none') ctx.warnings.add(`svg: ${m} not supported, markers dropped`);
  }
  return Object.keys(svgAttrs).length ? { fills, strokes, svgAttrs } : { fills, strokes };
}

function commonProps(el: XmlElement, c: Computed, ctx: Ctx) {
  const out: { name: string; opacity?: number; hidden?: boolean; blendMode?: string } = {
    name: elementName(el),
  };
  const op = parseOpacity(c.own.opacity);
  if (op !== 1) out.opacity = op;
  if (
    c.own.display === 'none' ||
    c.inherited.visibility === 'hidden' ||
    c.inherited.visibility === 'collapse'
  ) {
    out.hidden = true;
  }
  const blend = c.own['mix-blend-mode'];
  if (blend && blend !== 'normal') {
    if (BLEND_MODES.has(blend)) out.blendMode = blend;
    else ctx.warnings.add(`svg: mix-blend-mode "${blend}" not supported`);
  }
  for (const k of ['clip-path', 'mask', 'filter'] as const) {
    const v = c.own[k];
    if (v && v !== 'none')
      ctx.warnings.add(`svg: ${k} on <${stripPrefix(el.name)}> not supported, ignored`);
  }
  return out;
}

/** Columns of the linear part are orthogonal: a box stays a (rotated/scaled) box. */
function keepsRightAngles(m: Matrix): boolean {
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  return Math.abs(m.a * m.c + m.b * m.d) <= 1e-9 * Math.max(1, sx * sy);
}

function pathSpecFrom(
  segs: PathSegment[],
  ctm: Matrix,
  el: XmlElement,
  c: Computed,
  ctx: Ctx,
  allowFill = true,
): PathSpec | null {
  if (segs.length === 0) return null;
  const content = transformPathContent(segs, ctm);
  const open = !segs.some((s) => s.command === 'close-path');
  return {
    kind: 'path',
    ...commonProps(el, c, ctx),
    ...buildPaints(c.inherited, c.own, ctm, ctx, { allowFill, openPath: open }),
    geometry: pathGeometry(content),
    content,
  };
}

function ellipseSegments(cx: number, cy: number, rx: number, ry: number): PathSegment[] {
  return parsePathData(
    `M${cx - rx},${cy} A${rx},${ry} 0 1 0 ${cx + rx},${cy} A${rx},${ry} 0 1 0 ${cx - rx},${cy} Z`,
  );
}

function roundedRectSegments(
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  ry: number,
): PathSegment[] {
  if (rx <= 0 || ry <= 0) return parsePathData(`M${x},${y} H${x + w} V${y + h} H${x} Z`);
  return parsePathData(
    `M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} ` +
      `A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} ` +
      `V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`,
  );
}

function pointsList(v: string | undefined, ctx: Ctx, tag: string): Array<[number, number]> {
  const nums = (v ?? '').match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)?.map(Number) ?? [];
  if (nums.length % 2 === 1)
    ctx.warnings.add(`svg: <${tag}> has an odd number of coordinates; last one ignored`);
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i]!, nums[i + 1]!]);
  return out;
}

function viewBoxMatrix(vb: Rect, target: Rect, par: string | undefined, ctx: Ctx): Matrix {
  const sx = target.width / vb.width;
  const sy = target.height / vb.height;
  const parts = (par ?? 'xMidYMid meet').trim().split(/\s+/);
  const align = parts[0] === 'defer' ? parts[1] : parts[0];
  const mode = parts[parts[0] === 'defer' ? 2 : 1] ?? 'meet';
  if (align === 'none')
    return multiply(translate(target.x - vb.x * sx, target.y - vb.y * sy), scale(sx, sy));
  const s = mode === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
  if (mode === 'slice' && Math.abs(sx - sy) > 1e-9) {
    ctx.warnings.add(
      'svg: preserveAspectRatio "slice" overflows the target box (no clipping applied)',
    );
  }
  const m = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/.exec(align ?? 'xMidYMid');
  if (!m) ctx.warnings.add(`svg: invalid preserveAspectRatio "${par}", using xMidYMid meet`);
  const fx = { Min: 0, Mid: 0.5, Max: 1 }[(m?.[1] ?? 'Mid') as 'Min' | 'Mid' | 'Max'];
  const fy = { Min: 0, Mid: 0.5, Max: 1 }[(m?.[2] ?? 'Mid') as 'Min' | 'Mid' | 'Max'];
  const tx = target.x + (target.width - vb.width * s) * fx - vb.x * s;
  const ty = target.y + (target.height - vb.height * s) * fy - vb.y * s;
  return multiply(translate(tx, ty), scale(s, s));
}

function parseViewBox(v: string | undefined): Rect | null {
  if (!v) return null;
  const n = v
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x)) || n[2]! <= 0 || n[3]! <= 0) return null;
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}

function walk(el: XmlElement, ctm: Matrix, parent: Inherited, ctx: Ctx): ShapeSpec[] {
  const tag = stripPrefix(el.name);
  // Resources (defs, gradients, symbols…) are only rendered through references, reported where used.
  if (NON_RENDERED.has(tag)) return [];
  if (UNSUPPORTED_RENDERED.has(tag)) {
    const what = tag === 'use' ? '<use> references' : `<${tag}>`;
    ctx.warnings.add(
      `svg: ${what} not supported, dropped${tag === 'text' ? ` (text: "${textContent(el).trim().slice(0, 40)}")` : ''}`,
    );
    return [];
  }
  const c = computeStyle(el, parent, ctx);
  const m = el.attrs.transform
    ? multiply(ctm, parseTransformAttrWarn(el.attrs.transform, ctx))
    : ctm;
  const ref = Math.hypot(ctx.vw, ctx.vh) / Math.SQRT2;

  switch (tag) {
    case 'svg':
    case 'g':
    case 'a':
    case 'switch': {
      let inner = m;
      let saved: [number, number] | null = null;
      if (tag === 'switch')
        ctx.warnings.add('svg: <switch> rendered as a group (all children kept)');
      if (tag === 'svg') {
        // Nested viewport.
        const x = parseLength(el.attrs.x, ctx.vw, ctx) ?? 0;
        const y = parseLength(el.attrs.y, ctx.vh, ctx) ?? 0;
        const w = parseLength(el.attrs.width, ctx.vw, ctx) ?? ctx.vw;
        const h = parseLength(el.attrs.height, ctx.vh, ctx) ?? ctx.vh;
        const vb = parseViewBox(el.attrs.viewBox);
        inner = multiply(m, translate(x, y));
        if (vb)
          inner = multiply(
            inner,
            viewBoxMatrix(
              vb,
              { x: 0, y: 0, width: w, height: h },
              el.attrs.preserveAspectRatio,
              ctx,
            ),
          );
        saved = [ctx.vw, ctx.vh];
        ctx.vw = vb?.width ?? w;
        ctx.vh = vb?.height ?? h;
        ctx.warnings.add('svg: nested <svg> viewport is not clipped');
      }
      const children = el.children.flatMap((ch) =>
        ch.type === 'element' ? walk(ch, inner, c.inherited, ctx) : [],
      );
      if (saved) [ctx.vw, ctx.vh] = saved;
      if (children.length === 0) return [];
      return [
        {
          kind: 'group',
          ...commonProps(el, c, ctx),
          fills: [],
          strokes: [],
          geometry: groupGeometry(children.map(specPoints)),
          children,
        },
      ];
    }
    case 'path': {
      const d = el.attrs.d ?? '';
      const warnings: string[] = [];
      const segs = parsePathData(d, warnings);
      for (const w of warnings) ctx.warnings.add(`svg: ${w}`);
      const spec = pathSpecFrom(segs, m, el, c, ctx);
      if (!spec && d.trim()) ctx.warnings.add('svg: <path> with unusable "d" dropped');
      return spec ? [spec] : [];
    }
    case 'line': {
      const x1 = parseLength(el.attrs.x1, ctx.vw, ctx) ?? 0;
      const y1 = parseLength(el.attrs.y1, ctx.vh, ctx) ?? 0;
      const x2 = parseLength(el.attrs.x2, ctx.vw, ctx) ?? 0;
      const y2 = parseLength(el.attrs.y2, ctx.vh, ctx) ?? 0;
      const segs: PathSegment[] = [
        { command: 'move-to', params: { x: x1, y: y1 } },
        { command: 'line-to', params: { x: x2, y: y2 } },
      ];
      const spec = pathSpecFrom(segs, m, el, c, ctx, false);
      return spec ? [spec] : [];
    }
    case 'polyline':
    case 'polygon': {
      const pts = pointsList(el.attrs.points, ctx, tag);
      if (pts.length === 0) return [];
      const segs: PathSegment[] = pts.map(
        ([x, y], i) =>
          ({ command: i === 0 ? 'move-to' : 'line-to', params: { x, y } }) as PathSegment,
      );
      if (tag === 'polygon') segs.push({ command: 'close-path' });
      const spec = pathSpecFrom(segs, m, el, c, ctx);
      return spec ? [spec] : [];
    }
    case 'rect': {
      const x = parseLength(el.attrs.x, ctx.vw, ctx) ?? 0;
      const y = parseLength(el.attrs.y, ctx.vh, ctx) ?? 0;
      const w = parseLength(el.attrs.width, ctx.vw, ctx) ?? 0;
      const h = parseLength(el.attrs.height, ctx.vh, ctx) ?? 0;
      if (w <= 0 || h <= 0) {
        ctx.warnings.add('svg: <rect> with zero or negative size is not rendered; skipped');
        return [];
      }
      let rx = parseLength(el.attrs.rx, ctx.vw, ctx);
      let ry = parseLength(el.attrs.ry, ctx.vh, ctx);
      if (rx == null || rx < 0) rx = ry != null && ry >= 0 ? ry : 0;
      if (ry == null || ry < 0) ry = rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      const circular = Math.abs(rx * sx - ry * sy) <= 1e-9 * Math.max(1, rx * sx);
      if (keepsRightAngles(m) && circular) {
        const spec: RectSpec = {
          kind: 'rect',
          ...commonProps(el, c, ctx),
          ...buildPaints(c.inherited, c.own, m, ctx, { allowFill: true, openPath: false }),
          geometry: geometryFromMatrix({ x, y, width: w, height: h }, m),
        };
        if (rx > 0) spec.radius = rx * sx;
        return [spec];
      }
      const spec = pathSpecFrom(roundedRectSegments(x, y, w, h, rx, ry), m, el, c, ctx);
      return spec ? [spec] : [];
    }
    case 'circle':
    case 'ellipse': {
      const cx = parseLength(el.attrs.cx, ctx.vw, ctx) ?? 0;
      const cy = parseLength(el.attrs.cy, ctx.vh, ctx) ?? 0;
      let rx: number;
      let ry: number;
      if (tag === 'circle') {
        rx = ry = parseLength(el.attrs.r, ref, ctx) ?? 0;
      } else {
        const prx = parseLength(el.attrs.rx, ctx.vw, ctx);
        const pry = parseLength(el.attrs.ry, ctx.vh, ctx);
        rx = prx ?? pry ?? 0;
        ry = pry ?? prx ?? 0;
      }
      if (rx <= 0 || ry <= 0) {
        ctx.warnings.add(`svg: <${tag}> with zero radius is not rendered; skipped`);
        return [];
      }
      if (keepsRightAngles(m)) {
        return [
          {
            kind: 'circle',
            ...commonProps(el, c, ctx),
            ...buildPaints(c.inherited, c.own, m, ctx, { allowFill: true, openPath: false }),
            geometry: geometryFromMatrix(
              { x: cx - rx, y: cy - ry, width: 2 * rx, height: 2 * ry },
              m,
            ),
          },
        ];
      }
      const spec = pathSpecFrom(ellipseSegments(cx, cy, rx, ry), m, el, c, ctx);
      return spec ? [spec] : [];
    }
    default:
      ctx.warnings.add(`svg: unknown element <${tag}> dropped`);
      return [];
  }
}

function parseTransformAttrWarn(v: string, ctx: Ctx): Matrix {
  const w: string[] = [];
  const m = parseTransformAttr(v, w);
  for (const x of w) ctx.warnings.add(x);
  return m;
}

function specPoints(s: ShapeSpec): { points: ShapeGeometry['points'] } {
  return { points: s.geometry.points };
}

function collectIds(el: XmlElement, ids: Map<string, XmlElement>, styles: string[]): void {
  if (el.attrs.id && !ids.has(el.attrs.id)) ids.set(el.attrs.id, el);
  if (stripPrefix(el.name) === 'style') styles.push(textContent(el));
  for (const c of el.children) if (c.type === 'element') collectIds(c, ids, styles);
}

/**
 * Inline `<svg>` → shape specs placed into `target`. The viewBox is mapped
 * onto the target box honouring `preserveAspectRatio` (default
 * `xMidYMid meet`). Without a viewBox the intrinsic width/height (or
 * 300×150) is used as the source box.
 */
export function svgToShapeSpecs(
  svg: string,
  target: TargetBox,
  opts: SvgToSpecsOptions = {},
): SvgToSpecsResult {
  const xmlWarnings: string[] = [];
  const doc = parseXml(svg, xmlWarnings);
  const warnings = new Set<string>(xmlWarnings);
  const root = findElement(doc, 'svg');
  const defaultColor = (opts.currentColor && parseCssColor(opts.currentColor)) || {
    hex: '#000000',
    alpha: 1,
  };
  if (opts.currentColor && !parseCssColor(opts.currentColor)) {
    warnings.add(`svg: invalid currentColor "${opts.currentColor}", using #000000`);
  }

  const emptyGeometry = computeShapeGeometry({
    x: target.x,
    y: target.y,
    width: target.width ?? 0,
    height: target.height ?? 0,
  });
  if (!root) {
    warnings.add('svg: no <svg> element found');
    return {
      root: {
        kind: 'group',
        name: opts.name ?? 'svg',
        fills: [],
        strokes: [],
        geometry: emptyGeometry,
        children: [],
      },
      specs: [],
      viewport: emptyGeometry,
      matrix: identity(),
      warnings: [...warnings],
    };
  }

  const ids = new Map<string, XmlElement>();
  const styles: string[] = [];
  collectIds(root, ids, styles);
  const sheetWarnings: string[] = [];
  const rules = styles.flatMap((css) => parseStylesheet(css, sheetWarnings));
  for (const w of sheetWarnings) warnings.add(w);

  const vb0 = parseViewBox(root.attrs.viewBox);
  if (root.attrs.viewBox && !vb0)
    warnings.add(`svg: invalid viewBox "${root.attrs.viewBox}" ignored`);
  const iw = parseLength(root.attrs.width, 0, null);
  const ih = parseLength(root.attrs.height, 0, null);
  const usableW = root.attrs.width?.trim().endsWith('%') ? null : iw;
  const usableH = root.attrs.height?.trim().endsWith('%') ? null : ih;
  let vb = vb0;
  if (!vb) {
    const w = usableW ?? (usableH != null ? usableH * 2 : 300);
    const h = usableH ?? (usableW != null ? usableW / 2 : 150);
    if (usableW == null || usableH == null)
      warnings.add('svg: no viewBox and no width/height; assumed a 300×150 viewport');
    vb = { x: 0, y: 0, width: w, height: h };
  }
  const intrinsicW = usableW ?? vb.width;
  const intrinsicH = usableH ?? vb.height;
  let tw = target.width;
  let th = target.height;
  if (tw == null && th == null) {
    tw = intrinsicW;
    th = intrinsicH;
  } else if (tw == null) {
    tw = (th! * intrinsicW) / intrinsicH;
  } else if (th == null) {
    th = (tw * intrinsicH) / intrinsicW;
  }
  const targetRect = { x: target.x, y: target.y, width: tw!, height: th! };

  const ctx: Ctx = { warnings, rules, ids, vw: vb.width, vh: vb.height, defaultColor };
  const par = opts.preserveAspectRatio ?? root.attrs.preserveAspectRatio;
  const matrix = viewBoxMatrix(vb, targetRect, par, ctx);
  const rootTransform = root.attrs.transform
    ? parseTransformAttrWarn(root.attrs.transform, ctx)
    : identity();
  const base = multiply(matrix, rootTransform);

  const initial: Inherited = { ...INITIAL };
  const c = computeStyle(root, initial, ctx);
  const children = root.children.flatMap((ch) =>
    ch.type === 'element' ? walk(ch, base, c.inherited, ctx) : [],
  );
  const common = commonProps(root, c, ctx);
  const viewport = computeShapeGeometry(targetRect);
  const rootSpec: GroupSpec = {
    kind: 'group',
    ...common,
    name: opts.name ?? (root.attrs.id || root.attrs['inkscape:label'] ? common.name : 'svg'),
    fills: [],
    strokes: [],
    geometry: children.length ? groupGeometry(children.map(specPoints)) : viewport,
    children,
  };
  return { root: rootSpec, specs: children, viewport, matrix, warnings: [...warnings] };
}
