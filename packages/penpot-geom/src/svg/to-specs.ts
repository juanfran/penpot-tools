import type { Gradient, GradientStop, HexColor } from '@penpot-tools/converter/types';
import { gradientCovers, gradientFromPage, type PageGradient } from '../gradient.ts';
import { determinant, identity, multiply, scale, translate } from '../matrix.ts';
import { pathExtremities } from '../path/bounds.ts';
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
import type { Matrix, Point, Rect } from '../types.ts';
import { parseCssColor, parsePaint, type RgbaColor } from './color.ts';
import { matchRules, parseStyleAttr, parseStylesheet, type CssRule } from './style.ts';
import { parseTransformAttr } from './transform-attr.ts';
import { findElement, parseXml, stripPrefix, textContent, type XmlElement } from './xml.ts';

// ---------------------------------------------------------------------------
// Public types: shape SPECS. Plain data, no ids; another package turns them
// into Penpot shapes. Field names follow Penpot's JSON (camelCase).
// ---------------------------------------------------------------------------

/**
 * A solid colour or a Penpot gradient (`startX…endY` in the unit box of the
 * spec's own `selrect`, see `gradient.ts`).
 */
export type SpecFill =
  | { fillColor: string; fillOpacity: number; fillColorGradient?: never }
  | { fillColorGradient: Gradient; fillOpacity: number; fillColor?: never };

export type SpecStroke = SpecStrokeProps &
  (
    | { strokeColor: string; strokeColorGradient?: never }
    | { strokeColorGradient: Gradient; strokeColor?: never }
  );

export interface SpecStrokeProps {
  strokeOpacity: number;
  strokeWidth: number;
  /** SVG strokes straddle the outline. */
  strokeAlignment: 'center';
  strokeStyle: 'solid' | 'dashed';
  strokeCapStart?: StrokeCap;
  strokeCapEnd?: StrokeCap;
}

/** Penpot's stroke caps (paths: open ends only). */
export type StrokeCap =
  | 'round'
  | 'square'
  | 'line-arrow'
  | 'triangle-arrow'
  | 'square-marker'
  | 'circle-marker'
  | 'diamond-marker';

/** Penpot keeps these SVG-only attributes under `svgAttrs` (read by both renderers). */
export interface SpecSvgAttrs {
  fillRule?: 'evenodd';
  strokeLinejoin?: 'round' | 'bevel';
}

/**
 * Tokens a spec's solid fill / stroke came from: CSS custom property names
 * (no `--`) of a `var()` paint that `resolveVar` resolved.
 */
export interface SpecTokens {
  fill?: string;
  stroke?: string;
}

interface SpecCommon {
  name: string;
  fills: SpecFill[];
  strokes: SpecStroke[];
  tokens?: SpecTokens;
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
  /**
   * Value of the custom property `--name` (a token), or undefined when it is
   * unknown. `var(--name, fallback)` in presentation attributes, `style` and
   * `<style>` resolves through it (else its fallback, warned); a solid fill /
   * stroke painted by one is reported in the spec's `tokens`.
   */
  resolveVar?: (name: string) => string | undefined;
  /**
   * The caller crops the drawing to the target box (a clipping board, as the
   * svg viewport): `slice` is then described in `fit`, not warned as
   * overflowing.
   */
  clips?: boolean;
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
  /** The viewBox used (the authored one, else the intrinsic size at 0,0). */
  viewBox?: Rect;
  /**
   * How a viewBox of another aspect ratio sits in the target box, as the
   * browser draws it: `viewBox "0 132 560 164" in a 358×164 box: xMidYMid
   * meet scales it ×0.639 and centres it, 29.6px empty above and below; …`.
   * Undefined when it fills the box (same aspect, or `none`).
   */
  fit?: string;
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

/** Properties whose `var()` token is kept (bindable on the Penpot shape). */
type TokenProp = 'fill' | 'stroke' | 'color';

type Inherited = Record<(typeof INHERITED)[number], string> & {
  /** The token a paint's value came from (inherited with it). */
  varOf?: Partial<Record<TokenProp, string>>;
};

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
  /** Parent of every element, for the inherited `color` of gradient stops. */
  parents: Map<XmlElement, XmlElement>;
  /** Current viewport size in user units, for percentages. */
  vw: number;
  vh: number;
  defaultColor: RgbaColor;
  resolveVar?: (name: string) => string | undefined;
  /** The caller clips to the target box (`SvgToSpecsOptions.clips`). */
  clips?: boolean;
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

/**
 * Layer name of an SVG element: `data-name` (what penpot-tools markup writes,
 * the HTML layers' rule), an editor label, the `id`, else the tag.
 */
function elementName(el: XmlElement): string {
  return (
    nonEmpty(el.attrs['data-name']) ??
    nonEmpty(el.attrs['inkscape:label']) ??
    nonEmpty(el.attrs['sodipodi:label']) ??
    nonEmpty(el.attrs.id) ??
    stripPrefix(el.name)
  );
}

function nonEmpty(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

interface Computed {
  inherited: Inherited;
  own: Partial<Record<(typeof OWN)[number], string>>;
}

/** Index of the `)` closing the `(` at `open`, or -1. */
function closingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * `var(--name[, fallback])` substituted: the resolver's value, else the
 * fallback (warned). `token` is set when the whole value is one resolved
 * `var()`; `null` value = invalid (unknown and no fallback).
 */
function substituteVars(
  value: string,
  prop: string,
  ctx: Ctx,
): { value: string | null; token?: string } {
  const whole = /^\s*var\(/i.test(value);
  let out = '';
  let token: string | undefined;
  let i = 0;
  for (;;) {
    const at = value.toLowerCase().indexOf('var(', i);
    if (at === -1) break;
    const end = closingParen(value, at + 3);
    if (end === -1) return { value: null };
    const inner = value.slice(at + 4, end);
    const comma = inner.indexOf(',');
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim().replace(/^--/, '');
    const fallback = comma === -1 ? undefined : inner.slice(comma + 1).trim();
    const resolved = ctx.resolveVar?.(name);
    let sub: string | null;
    if (resolved !== undefined) {
      sub = resolved;
      if (whole && end === value.trimEnd().length - 1) token = name;
    } else if (fallback !== undefined) {
      const fb = substituteVars(fallback, prop, ctx);
      ctx.warnings.add(
        `svg: --${name} is not an active token in this file; ${prop} used its fallback ${fb.value ?? fallback}`,
      );
      sub = fb.value;
    } else {
      ctx.warnings.add(
        `svg: --${name} is not an active token in this file and has no fallback; ${prop} ignored`,
      );
      sub = null;
    }
    if (sub === null) return { value: null };
    out += value.slice(i, at) + sub;
    i = end + 1;
  }
  out += value.slice(i);
  return token ? { value: out.trim(), token } : { value: out.trim() };
}

const TOKEN_PROPS = new Set<string>(['fill', 'stroke', 'color']);

function computeStyle(el: XmlElement, parent: Inherited, ctx: Ctx): Computed {
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) if (PRESENTATION.has(k)) props[k] = v.trim();
  Object.assign(props, matchRules(ctx.rules, el), parseStyleAttr(el.attrs.style));
  let varOf = parent.varOf;
  for (const [k, v] of Object.entries(props)) {
    const bindable = TOKEN_PROPS.has(k);
    if (bindable && v !== 'inherit' && varOf?.[k as TokenProp]) {
      varOf = { ...varOf };
      delete varOf[k as TokenProp];
    }
    if (!/var\(/i.test(v)) continue;
    const r = substituteVars(v, k, ctx);
    if (r.value === null) {
      // invalid at computed-value time: inherited / initial value (CSS)
      delete props[k];
      continue;
    }
    props[k] = r.value;
    if (r.token && bindable) varOf = { ...varOf, [k]: r.token };
    else if (r.token)
      ctx.warnings.add(
        `svg: ${k}: var(--${r.token}) used its value ${r.value}; only fill and stroke tokens are linked`,
      );
  }
  if (props.marker && props.marker !== 'none') {
    props['marker-start'] ??= props.marker;
    props['marker-mid'] ??= props.marker;
    props['marker-end'] ??= props.marker;
  }
  const inherited: Inherited = { ...parent };
  if (varOf && Object.keys(varOf).length) inherited.varOf = varOf;
  else delete inherited.varOf;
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

/** What a paint is applied to: needed to place gradients. */
interface PaintTarget {
  /** Layer name, for warnings. */
  name: string;
  /** Bounding box of the geometry in the element's user space (`objectBoundingBox`), or null. */
  bbox: Rect | null;
  /** User space → page. */
  ctm: Matrix;
  /** The spec's geometry: Penpot gradients are relative to its selrect. */
  frame: ShapeGeometry | PathGeometry;
}

type ResolvedPaint =
  /** `colorAlpha`: the colour's own alpha, before `fill-opacity` / `stroke-opacity`. */
  | { kind: 'color'; hex: string; alpha: number; colorAlpha: number }
  | { kind: 'gradient'; gradient: Gradient; opacity: number };

const GRADIENT_TAGS = new Set(['linearGradient', 'radialGradient']);
/** render-wasm reads at most this many stops (`MAX-GRADIENT-STOPS`). */
const MAX_STOPS = 16;

/** Inherited properties at `el`, cascading from the root (for `currentColor` in stops). */
function inheritedAt(el: XmlElement, ctx: Ctx): Inherited {
  const chain: XmlElement[] = [];
  for (let e: XmlElement | undefined = el; e; e = ctx.parents.get(e)) chain.unshift(e);
  let inh: Inherited = { ...INITIAL };
  for (const e of chain) inh = computeStyle(e, inh, ctx).inherited;
  return inh;
}

function gradientLabel(el: XmlElement): string {
  return `<${stripPrefix(el.name)}${el.attrs.id ? ` id="${el.attrs.id}"` : ''}>`;
}

/** The gradient and the ones it inherits from through `href`, nearest first. */
function gradientChain(el: XmlElement, ctx: Ctx): XmlElement[] {
  const chain = [el];
  for (let cur = el; ; ) {
    const href = (cur.attrs.href ?? cur.attrs['xlink:href'])?.trim();
    if (!href) break;
    const next = href.startsWith('#') ? ctx.ids.get(href.slice(1)) : undefined;
    if (!next || !GRADIENT_TAGS.has(stripPrefix(next.name))) {
      ctx.warnings.add(
        `svg: ${gradientLabel(cur)} href "${href}" is not a gradient; not inherited`,
      );
      break;
    }
    if (chain.includes(next)) {
      ctx.warnings.add(`svg: ${gradientLabel(cur)} href "${href}" is circular; stopped there`);
      break;
    }
    chain.push(next);
    cur = next;
  }
  return chain;
}

function isStop(n: XmlElement['children'][number]): n is XmlElement {
  return n.type === 'element' && stripPrefix(n.name) === 'stop';
}

/** `<stop>`s → Penpot stops: offsets clamped to 0..1 and never decreasing (SVG rules). */
function readStops(el: XmlElement, ctx: Ctx, label: string): GradientStop[] {
  const out: GradientStop[] = [];
  let prev = 0;
  for (const s of el.children.filter(isStop)) {
    // stop-color / stop-opacity: attribute < <style> rules < style="".
    const props: Record<string, string> = {};
    for (const k of ['stop-color', 'stop-opacity']) {
      const v = s.attrs[k];
      if (v != null) props[k] = v.trim();
    }
    Object.assign(props, matchRules(ctx.rules, s), parseStyleAttr(s.attrs.style));
    for (const k of ['stop-color', 'stop-opacity']) {
      const v = props[k];
      if (v === undefined || !/var\(/i.test(v)) continue;
      const r = substituteVars(v, k, ctx);
      if (r.value === null) delete props[k];
      else props[k] = r.value;
      if (r.token)
        ctx.warnings.add(
          'svg: Penpot gradient stops cannot hold tokens; stop-color var() used the token value, not linked',
        );
    }
    const rawOffset = (s.attrs.offset ?? '0').trim();
    let offset = rawOffset.endsWith('%') ? parseFloat(rawOffset) / 100 : parseFloat(rawOffset);
    if (!Number.isFinite(offset)) {
      ctx.warnings.add(`svg: ${label}: invalid stop offset "${rawOffset}" read as 0`);
      offset = 0;
    }
    offset = Math.max(prev, clamp01(offset));
    prev = offset;
    const raw = props['stop-color'] ?? 'black';
    let color =
      raw.toLowerCase() === 'currentcolor'
        ? currentColorOf(inheritedAt(s, ctx), ctx)
        : parseCssColor(raw);
    if (!color) {
      ctx.warnings.add(`svg: ${label}: stop-color "${raw}" not supported, used black`);
      color = { hex: '#000000', alpha: 1 };
    }
    out.push({
      color: color.hex as HexColor,
      opacity: clamp01(color.alpha * parseOpacity(props['stop-opacity'])),
      offset,
    });
  }
  return out;
}

/**
 * `<linearGradient>` / `<radialGradient>` → a Penpot gradient relative to
 * the target's geometry. Coordinates, `gradientUnits`, `gradientTransform`
 * (skew included), stops and `href` inheritance map exactly; focal points
 * and reflect/repeat spreads are approximated with a warning.
 */
function resolveGradient(
  el: XmlElement,
  id: string,
  opacity: number,
  target: PaintTarget,
  corners: readonly Point[],
  ctx: Ctx,
  what: string,
): ResolvedPaint | null {
  const tag = stripPrefix(el.name) as 'linearGradient' | 'radialGradient';
  const label = `${tag} "#${id}" (${what} of "${target.name}")`;
  const chain = gradientChain(el, ctx);
  /** An attribute, inherited through href; coordinates only from gradients of the same kind. */
  const attr = (k: string, geometric = false): string | undefined => {
    for (const g of chain) {
      if (geometric && stripPrefix(g.name) !== tag) continue;
      const v = g.attrs[k];
      if (v != null) return v.trim();
    }
    return undefined;
  };
  const stopsEl = chain.find((g) => g.children.some(isStop));
  const stops = stopsEl ? readStops(stopsEl, ctx, label) : [];
  const solid = (s: GradientStop): ResolvedPaint => ({
    kind: 'color',
    hex: s.color,
    alpha: clamp01((s.opacity ?? 1) * opacity),
    colorAlpha: s.opacity ?? 1,
  });
  if (stops.length === 0) {
    ctx.warnings.add(`svg: ${label} has no stops; not painted (as in browsers)`);
    return null;
  }
  // SVG: one stop paints its colour.
  if (stops.length === 1) return solid(stops[0]!);
  const last = stops[stops.length - 1]!;

  const units = attr('gradientUnits') ?? 'objectBoundingBox';
  if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse')
    ctx.warnings.add(`svg: ${label}: invalid gradientUnits "${units}", using objectBoundingBox`);
  const obb = units !== 'userSpaceOnUse';
  let unitsMatrix = identity();
  if (obb) {
    const b = target.bbox;
    if (!b || !(b.width > 1e-9) || !(b.height > 1e-9)) {
      ctx.warnings.add(
        `svg: ${label}: objectBoundingBox units on a shape without width or height are not painted (as in browsers); dropped`,
      );
      return null;
    }
    unitsMatrix = { a: b.width, b: 0, c: 0, d: b.height, e: b.x, f: b.y };
  }
  const diag = Math.hypot(ctx.vw, ctx.vh) / Math.SQRT2;
  const len = (k: string, ref: number, def: string): number => {
    const v = attr(k, true);
    const n = parseLength(v ?? def, obb ? 1 : ref, ctx);
    if (n != null) return n;
    ctx.warnings.add(`svg: ${label}: invalid ${k} "${v}", using ${def}`);
    return parseLength(def, obb ? 1 : ref, ctx)!;
  };
  const gt = attr('gradientTransform');
  const gradientTransform = gt ? parseTransformAttrWarn(gt, ctx) : identity();

  let canonical: Matrix;
  if (tag === 'linearGradient') {
    const x1 = len('x1', ctx.vw, '0%');
    const y1 = len('y1', ctx.vh, '0%');
    const x2 = len('x2', ctx.vw, '100%');
    const y2 = len('y2', ctx.vh, '0%');
    const vx = x2 - x1;
    const vy = y2 - y1;
    // SVG: a zero-length gradient paints its last stop.
    if (vx === 0 && vy === 0) return solid(last);
    // Gradient space: t along (vx, vy), colour lines perpendicular to it.
    canonical = { a: vx, b: vy, c: -vy, d: vx, e: x1, f: y1 };
  } else {
    const cx = len('cx', ctx.vw, '50%');
    const cy = len('cy', ctx.vh, '50%');
    const r = len('r', diag, '50%');
    const fx = attr('fx', true) != null ? len('fx', ctx.vw, '50%') : cx;
    const fy = attr('fy', true) != null ? len('fy', ctx.vh, '50%') : cy;
    const fr = len('fr', diag, '0%');
    if (r < 0) {
      ctx.warnings.add(`svg: ${label}: negative r is an error; not painted`);
      return null;
    }
    // SVG: a zero radius paints the last stop.
    if (r === 0) return solid(last);
    const eps = 1e-9 * Math.max(1, r);
    if (Math.abs(fx - cx) > eps || Math.abs(fy - cy) > eps)
      ctx.warnings.add(
        `svg: ${label}: focal point (fx/fy) not supported by Penpot, approximated as centred`,
      );
    if (fr > 0) ctx.warnings.add(`svg: ${label}: focal radius fr not supported, read as 0`);
    canonical = { a: r, b: 0, c: 0, d: r, e: cx, f: cy };
  }
  const pg: PageGradient = {
    type: tag === 'linearGradient' ? 'linear' : 'radial',
    matrix: multiply(target.ctm, unitsMatrix, gradientTransform, canonical),
    stops,
  };
  const spread = attr('spreadMethod') ?? 'pad';
  if (spread !== 'pad' && !gradientCovers(pg, corners)) {
    ctx.warnings.add(
      `svg: ${label}: spreadMethod "${spread}" not supported by Penpot, approximated as "pad"`,
    );
  }
  const gradient = gradientFromPage(pg, target.frame);
  if (!gradient) {
    ctx.warnings.add(`svg: ${label}: degenerate gradient, approximated with its last stop colour`);
    return solid(last);
  }
  if (stops.length > MAX_STOPS)
    ctx.warnings.add(`svg: ${label}: ${stops.length} stops; Penpot renders the first ${MAX_STOPS}`);
  return { kind: 'gradient', gradient, opacity: clamp01(opacity) };
}

/** Resolve a paint to a colour or a gradient, warning about anything approximated. */
function resolvePaint(
  value: string,
  opacity: number,
  inh: Inherited,
  ctx: Ctx,
  what: 'fill' | 'stroke',
  target: PaintTarget,
  corners: readonly Point[],
): ResolvedPaint | null {
  const paint = parsePaint(value, currentColorOf(inh, ctx));
  switch (paint.kind) {
    case 'none':
      return null;
    case 'color':
      return {
        kind: 'color',
        hex: paint.color.hex,
        alpha: clamp01(paint.color.alpha * opacity),
        colorAlpha: paint.color.alpha,
      };
    case 'invalid':
      ctx.warnings.add(`svg: invalid ${what} "${paint.value}" ignored`);
      return null;
    case 'url': {
      const ref = ctx.ids.get(paint.id);
      const tag = ref ? stripPrefix(ref.name) : null;
      if (ref && tag && GRADIENT_TAGS.has(tag))
        return resolveGradient(ref, paint.id, opacity, target, corners, ctx, what);
      const fb = paint.fallback;
      if (fb && fb.kind === 'color') {
        ctx.warnings.add(
          `svg: ${what} url(#${paint.id}) of "${target.name}" not supported, used its fallback colour ${fb.color.hex}`,
        );
        return {
          kind: 'color',
          hex: fb.color.hex,
          alpha: clamp01(fb.color.alpha * opacity),
          colorAlpha: fb.color.alpha,
        };
      }
      ctx.warnings.add(
        ref
          ? `svg: ${tag} paint "#${paint.id}" (${what} of "${target.name}") not supported, dropped`
          : `svg: ${what} of "${target.name}" references missing "#${paint.id}", dropped`,
      );
      return null;
    }
  }
}

interface Paints {
  fills: SpecFill[];
  strokes: SpecStroke[];
  svgAttrs?: SpecSvgAttrs;
  tokens?: SpecTokens;
}

/**
 * The token a solid paint came from: its own `var()`, or `color`'s through
 * `currentColor`. Not when `fill-opacity` / `stroke-opacity` makes the paint's
 * alpha differ from the token's: Penpot's colour token sets the paint's
 * opacity to its own, so the link would make it opaque (warned with
 * link-matching's `translucent` wording).
 */
function paintToken(
  inh: Inherited,
  what: 'fill' | 'stroke',
  paint: { alpha: number; colorAlpha: number },
  ctx: Ctx,
): string | undefined {
  const own = inh.varOf?.[what];
  const token =
    own ?? (inh[what].trim().toLowerCase() === 'currentcolor' ? inh.varOf?.color : undefined);
  if (!token || Math.abs(paint.alpha - paint.colorAlpha) < 1e-3) return token;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  ctx.warnings.add(
    `svg: ${what} var(--${token}) @ ${pct(paint.alpha)}: translucent, not linked (a colour token would set the paint's opacity to ${pct(paint.colorAlpha)}; a token with that alpha links)`,
  );
  return undefined;
}

/**
 * A `marker-start` / `marker-end` as one of Penpot's stroke caps, read from
 * the marker's first shape (the converter's own markers read back exactly):
 * a circle / ellipse → `circle-marker`, a rect → `square-marker`, a closed
 * path / polygon of 3 points → `triangle-arrow`, of 4 with its points on the
 * middle of its box's sides → `diamond-marker` (else `square-marker`), an
 * open path / polyline (a chevron) or the converter's 6-point outline →
 * `line-arrow`. Anything else is the nearest (`approx` says what was read).
 */
function markerCap(value: string, ctx: Ctx): { cap: StrokeCap; approx?: string } | null {
  const id = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)$/.exec(value.trim())?.[1];
  const marker = id ? ctx.ids.get(id) : undefined;
  if (!marker || stripPrefix(marker.name) !== 'marker') return null;
  const shape = marker.children.find(
    (c): c is XmlElement =>
      c.type === 'element' &&
      ['path', 'polygon', 'polyline', 'circle', 'ellipse', 'rect', 'line'].includes(
        stripPrefix(c.name),
      ),
  );
  if (!shape) return null;
  const tag = stripPrefix(shape.name);
  if (tag === 'circle' || tag === 'ellipse') return { cap: 'circle-marker' };
  if (tag === 'rect') return { cap: 'square-marker' };
  if (tag === 'line') return { cap: 'line-arrow', approx: 'a line' };
  let pts: Point[] = [];
  let closed = tag === 'polygon';
  if (tag === 'path') {
    const segs = parsePathData(shape.attrs.d ?? '');
    closed = segs.some((sg) => sg.command === 'close-path');
    for (const sg of segs)
      if (sg.command !== 'close-path') pts.push({ x: sg.params.x, y: sg.params.y });
  } else {
    const n = (shape.attrs.points ?? '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    for (let i = 0; i + 1 < n.length; i += 2) pts.push({ x: n[i]!, y: n[i + 1]! });
  }
  // drop a closing point repeated on the first
  const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  if (pts.length > 1 && same(pts[0]!, pts[pts.length - 1]!)) {
    pts = pts.slice(0, -1);
    closed = true;
  }
  const fill = (shape.attrs.fill ?? '').trim();
  if (!closed || fill === 'none')
    return { cap: 'line-arrow', ...(closed ? { approx: 'an unfilled outline' } : {}) };
  if (pts.length === 3) return { cap: 'triangle-arrow' };
  if (pts.length === 6) return { cap: 'line-arrow' };
  if (pts.length === 4) {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const mid = (p: Point) =>
      (Math.abs(p.x - (x0 + x1) / 2) < 1e-6 &&
        (Math.abs(p.y - y0) < 1e-6 || Math.abs(p.y - y1) < 1e-6)) ||
      (Math.abs(p.y - (y0 + y1) / 2) < 1e-6 &&
        (Math.abs(p.x - x0) < 1e-6 || Math.abs(p.x - x1) < 1e-6));
    return { cap: pts.every(mid) ? 'diamond-marker' : 'square-marker' };
  }
  return { cap: 'triangle-arrow', approx: `a ${pts.length}-point shape` };
}

/** The corners of a box pushed out by `d` on every side (a stroke's reach). */
function outset(pts: readonly Point[], d: number): Point[] {
  if (d <= 0) return [...pts];
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  return pts.map((p) => {
    const l = Math.hypot(p.x - cx, p.y - cy) || 1;
    const k = (d * Math.SQRT2) / l;
    return { x: p.x + (p.x - cx) * k, y: p.y + (p.y - cy) * k };
  });
}

function buildPaints(
  inh: Inherited,
  own: Computed['own'],
  ctm: Matrix,
  ctx: Ctx,
  opts: { allowFill: boolean; openPath: boolean; target: PaintTarget },
): Paints {
  const fills: SpecFill[] = [];
  const strokes: SpecStroke[] = [];
  const svgAttrs: SpecSvgAttrs = {};
  const tokens: SpecTokens = {};
  const corners = opts.target.frame.points;
  if (opts.allowFill) {
    const fill = resolvePaint(
      inh.fill,
      parseOpacity(inh['fill-opacity']),
      inh,
      ctx,
      'fill',
      opts.target,
      corners,
    );
    if (fill?.kind === 'color') {
      fills.push({ fillColor: fill.hex, fillOpacity: fill.alpha });
      const t = paintToken(inh, 'fill', fill, ctx);
      if (t) tokens.fill = t;
    } else if (fill) fills.push({ fillColorGradient: fill.gradient, fillOpacity: fill.opacity });
    if (fill && inh['fill-rule'] === 'evenodd') svgAttrs.fillRule = 'evenodd';
  }
  const nonScaling = own['vector-effect'] === 'non-scaling-stroke';
  const factor = nonScaling ? 1 : Math.sqrt(Math.abs(determinant(ctm)));
  const width =
    Math.max(
      0,
      parseLength(inh['stroke-width'], Math.hypot(ctx.vw, ctx.vh) / Math.SQRT2, ctx) ?? 1,
    ) * factor;
  const stroke =
    width > 0
      ? resolvePaint(
          inh.stroke,
          parseOpacity(inh['stroke-opacity']),
          inh,
          ctx,
          'stroke',
          opts.target,
          outset(corners, width / 2),
        )
      : null;
  if (stroke) {
    const sx = Math.hypot(ctm.a, ctm.b);
    const sy = Math.hypot(ctm.c, ctm.d);
    if (!nonScaling && Math.abs(sx - sy) > 1e-6 * Math.max(sx, sy)) {
      ctx.warnings.add(
        'svg: stroke width under a non-uniform scale approximated with the average scale',
      );
    }
    const props: SpecStrokeProps = {
      strokeOpacity: stroke.kind === 'color' ? stroke.alpha : stroke.opacity,
      strokeWidth: width,
      strokeAlignment: 'center',
      strokeStyle: 'solid',
    };
    const dash = inh['stroke-dasharray'].trim();
    if (dash && dash !== 'none' && !/^0(\s*,?\s*0)*$/.test(dash)) {
      props.strokeStyle = 'dashed';
      ctx.warnings.add(`svg: stroke-dasharray "${dash}" approximated as a dashed stroke`);
    }
    const cap = inh['stroke-linecap'].trim();
    if (cap === 'round' || cap === 'square') {
      // Penpot only stores caps on open paths; on closed outlines a cap has no visible effect.
      if (opts.openPath) {
        props.strokeCapStart = cap;
        props.strokeCapEnd = cap;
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
    strokes.push(
      stroke.kind === 'color'
        ? { strokeColor: stroke.hex, ...props }
        : { strokeColorGradient: stroke.gradient, ...props },
    );
    const t = stroke.kind === 'color' ? paintToken(inh, 'stroke', stroke, ctx) : undefined;
    if (t) tokens.stroke = t;
  }
  for (const m of ['marker-start', 'marker-mid', 'marker-end'] as const) {
    const v = inh[m];
    if (!v || v === 'none') continue;
    const cap = m !== 'marker-mid' && opts.openPath ? markerCap(v, ctx) : null;
    const stroke = strokes[0];
    if (cap && stroke) {
      if (m === 'marker-start') stroke.strokeCapStart = cap.cap;
      else stroke.strokeCapEnd = cap.cap;
      if (cap.approx)
        ctx.warnings.add(`svg: ${m} ${v} drawn as Penpot's ${cap.cap} stroke cap (${cap.approx})`);
      continue;
    }
    ctx.warnings.add(
      m === 'marker-mid'
        ? 'svg: marker-mid not supported (Penpot has caps on the ends only), dropped'
        : `svg: ${m} ${v} dropped (${!stroke ? 'no stroke' : !opts.openPath ? 'Penpot caps only open paths' : 'not a marker it can read'}); Penpot's stroke caps: line-arrow, triangle-arrow, square-marker, circle-marker, diamond-marker, round, square`,
    );
  }
  return {
    fills,
    strokes,
    ...(Object.keys(svgAttrs).length ? { svgAttrs } : {}),
    ...(Object.keys(tokens).length ? { tokens } : {}),
  };
}

/** Bounding box of user-space points, no minimum size (`objectBoundingBox`). */
function boxOf(pts: readonly Point[]): Rect | null {
  if (pts.length === 0) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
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
  const common = commonProps(el, c, ctx);
  const geometry = pathGeometry(content);
  const target: PaintTarget = {
    name: common.name,
    bbox: boxOf(pathExtremities(segs, { exact: true })),
    ctm,
    frame: geometry,
  };
  return {
    kind: 'path',
    ...common,
    ...buildPaints(c.inherited, c.own, ctm, ctx, { allowFill, openPath: open, target }),
    geometry,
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
  if (mode === 'slice' && Math.abs(sx - sy) > 1e-9 && !ctx.clips) {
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

const px = (n: number) => String(Math.round(n * 10) / 10);

/**
 * `viewBox "…" in a W×H box: <par> scales it ×s and centres it, N px empty
 * above and below` (meet) / `…, cropping N px left and right` (slice), or
 * undefined when the viewBox fills the box.
 */
function describeFit(
  vb: Rect,
  target: Rect,
  par: string | undefined,
  authored: string | undefined,
): string | undefined {
  const parts = (par ?? 'xMidYMid meet').trim().split(/\s+/);
  const align = (parts[0] === 'defer' ? parts[1] : parts[0]) ?? 'xMidYMid';
  const mode = parts[parts[0] === 'defer' ? 2 : 1] ?? 'meet';
  if (align === 'none') return undefined;
  const m = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/.exec(align);
  if (!m) return undefined;
  const sx = target.width / vb.width;
  const sy = target.height / vb.height;
  const s = mode === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
  const dw = target.width - vb.width * s;
  const dh = target.height - vb.height * s;
  const horizontal = Math.abs(dw) > Math.abs(dh);
  const d = Math.abs(horizontal ? dw : dh);
  if (d < 0.5) return undefined;
  const where = horizontal ? m[1]! : m[2]!;
  const [a, b] = horizontal ? ['left', 'right'] : ['above', 'below'];
  const side =
    where === 'Mid'
      ? `${px(d / 2)}px ${mode === 'slice' ? 'cut off' : 'empty'} ${a} and ${b}`
      : mode === 'slice'
        ? `${px(d)}px cut off ${where === 'Min' ? b : a}`
        : `${px(d)}px empty ${where === 'Min' ? b : a}`;
  const how =
    mode === 'slice'
      ? `scales it ×${Math.round(s * 1000) / 1000} to cover the box, ${side}`
      : `scales it ×${Math.round(s * 1000) / 1000}${where === 'Mid' ? ' and centres it' : ''}, ${side}`;
  const size = mode === 'slice' ? '' : `, or size the box ${px(vb.width * s)}×${px(vb.height * s)}`;
  return `viewBox "${authored ?? `${vb.x} ${vb.y} ${vb.width} ${vb.height}`}" in a ${px(target.width)}×${px(target.height)} box: ${align} ${mode} ${how} (as in the browser); preserveAspectRatio="none" stretches it${size}`;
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
        const box = { x, y, width: w, height: h };
        const common = commonProps(el, c, ctx);
        const geometry = geometryFromMatrix(box, m);
        const target = { name: common.name, bbox: box, ctm: m, frame: geometry };
        const spec: RectSpec = {
          kind: 'rect',
          ...common,
          ...buildPaints(c.inherited, c.own, m, ctx, { allowFill: true, openPath: false, target }),
          geometry,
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
        const box = { x: cx - rx, y: cy - ry, width: 2 * rx, height: 2 * ry };
        const common = commonProps(el, c, ctx);
        const geometry = geometryFromMatrix(box, m);
        const target = { name: common.name, bbox: box, ctm: m, frame: geometry };
        return [
          {
            kind: 'circle',
            ...common,
            ...buildPaints(c.inherited, c.own, m, ctx, {
              allowFill: true,
              openPath: false,
              target,
            }),
            geometry,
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

function collectIds(
  el: XmlElement,
  ids: Map<string, XmlElement>,
  styles: string[],
  parents: Map<XmlElement, XmlElement>,
): void {
  if (el.attrs.id && !ids.has(el.attrs.id)) ids.set(el.attrs.id, el);
  if (stripPrefix(el.name) === 'style') styles.push(textContent(el));
  for (const c of el.children) {
    if (c.type !== 'element') continue;
    parents.set(c, el);
    collectIds(c, ids, styles, parents);
  }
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
  const parents = new Map<XmlElement, XmlElement>();
  collectIds(root, ids, styles, parents);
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

  const ctx: Ctx = {
    warnings,
    rules,
    ids,
    parents,
    vw: vb.width,
    vh: vb.height,
    defaultColor,
    ...(opts.resolveVar ? { resolveVar: opts.resolveVar } : {}),
    ...(opts.clips ? { clips: true } : {}),
  };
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
    name:
      opts.name ??
      (root.attrs['data-name'] || root.attrs.id || root.attrs['inkscape:label']
        ? common.name
        : 'svg'),
    fills: [],
    strokes: [],
    geometry: children.length ? groupGeometry(children.map(specPoints)) : viewport,
    children,
  };
  const fit = vb0 ? describeFit(vb, targetRect, par, root.attrs.viewBox?.trim()) : undefined;
  return {
    root: rootSpec,
    specs: children,
    viewport,
    matrix,
    warnings: [...warnings],
    viewBox: vb,
    ...(fit ? { fit } : {}),
  };
}
