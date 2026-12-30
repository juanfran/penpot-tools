/**
 * Code-export passes over the converter's compact HTML (`shapeToCode` /
 * `pageToCode` run them before extracting classes). They give the code the
 * design system's meaning and the layout's intent, and keep every pixel
 * where it was:
 *
 * - **Tokens**: every applied token the style shows becomes
 *   `var(--token, value)` (radius, padding, margin, gaps, sizes, min/max,
 *   opacity, border width, shadow, the text's font size / weight / family /
 *   line height / letter spacing / case / decoration; fill and stroke colours
 *   the converter already writes as vars). `settleVars` (shape-code.ts)
 *   later puts a layer whose stored value is not the token's back to its
 *   literal.
 * - **Library colours** (no token): `var(--color-<name>, value)`, names
 *   unique; a
 *   one-colour SVG paints with `currentColor` and its colour moves to the
 *   `<svg>`'s `color` (same pixels, recolourable, and identical icons
 *   in other colours share one definition).
 * - **Typographies** (library typography or typography token): the text's
 *   font declarations move to one `typo-<name>` class, defined from the
 *   typography itself, when they all match it.
 * - **Components**: copies carry `data-component` (+ `data-variant`), and
 *   are summarised (name, variant, count, main id).
 * - **Layout sizing**: inside flex boards, `fill` is `flex: 1` /
 *   `align-self: stretch` and `hug` has no length (`fit-content` across)
 *   instead of the px Penpot computed, where CSS gives the same box.
 * - **Icons**: an `<svg>` drawn identically more than once is defined once
 *   (an HTML `<symbol>` + `<use>`, a JSX component).
 */
import type { HexColor, Shape, TextShape, Typography } from '../penpot.types';
import { cssVarIdent } from './tokens';
import { hexOpacityToCss } from './utils/color';
import { shapeBox } from './utils/geometry';
import { pascal } from './utils/case';
import { num, numText, px } from './utils/css';
import {
  compact4,
  elements,
  formatStyle,
  insideSvg,
  serializeNode,
  splitTopLevel,
  StyleMap,
  type HElement,
  type HNode,
} from './utils/html-tree';

/** Library data the export names things from (the file's own, plus linked libraries'). */
export interface CodeLibrary {
  colors?: Record<
    string,
    {
      name?: string;
      path?: string | null;
      color?: string;
      opacity?: number;
      gradient?: unknown;
      image?: unknown;
    }
  >;
  typographies?: Record<string, Partial<Typography>>;
  /**
   * Token name → what applying it resolves to now (active sets / theme).
   * Defines the design block's values; a layer whose stored value differs
   * (a stale token) keeps its literal value.
   */
  tokens?: Record<string, { type?: string; resolved?: unknown }>;
  components?: Record<
    string,
    {
      name?: string;
      path?: string | null;
      mainInstanceId?: string | null;
      variantProperties?: { name: string; value: string }[] | null;
      deleted?: boolean;
    }
  >;
}

export interface ComponentUse {
  /** `Path / Name` of the component (the copy's layer name when the library is not loaded). */
  name: string;
  /** `Prop=Value, …` of a variant. */
  variant?: string;
  componentId: string;
  /** The main's root layer (`mainInstanceId`, else the copy's `shapeRef`). */
  mainId?: string;
  /** The library holding it was not loaded: the name is the copy's layer name. */
  nameFromLayer?: boolean;
  count: number;
  /** Ids of the copies, in document order. */
  ids: string[];
  /** `components: 'reference'`: defined once under this name (`data-define` / function). */
  definedAs?: string;
  /** Its props. */
  props?: string[];
  /** The definition is the main (else a copy). */
  fromMain?: boolean;
}

export interface ExportPassResult {
  /** `typo-…` class → its declarations. */
  typographyClasses: Map<string, string>;
  components: ComponentUse[];
}

type Objects = Record<string, Shape>;
type Applied = Record<string, string | undefined>;

/** `Heading` + `H1` → `Heading / H1` (a library asset's full name). */
export const joinPath = (path: unknown, name: unknown) =>
  [path, name]
    .filter((s): s is string => typeof s === 'string' && !!s.trim())
    .join(' / ')
    .replace(/\s*\/\s*/g, ' / ');

/** A class / id slug: `Heading / H1` → `heading-h1`, `2x` → `_2x` ('' when nothing is left). */
export function slug(name: string | undefined): string {
  const s = (name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return /^\d/.test(s) ? `_${s}` : s;
}

/**
 * `color-<name>` per library colour, unique: two colours whose names slug
 * alike (or a token's var of the same name) get `-2`, `-3`…
 */
function libraryColorVarNames(library: CodeLibrary, objects: Objects): Map<string, string> {
  const taken = new Set<string>();
  for (const s of Object.values(objects))
    for (const t of Object.values((s.appliedTokens ?? {}) as Applied))
      if (t) taken.add(cssVarIdent(t));
  const out = new Map<string, string>();
  const ids = Object.keys(library.colors ?? {}).sort();
  for (const id of ids) {
    const c = library.colors![id]!;
    const s = slug(joinPath(c.path, c.name));
    if (!s) continue;
    const base = s.startsWith('color') ? s : `color-${s}`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
    taken.add(name);
    out.set(id, name);
  }
  return out;
}

const cssVar = (tokenName: string, fallback: string) =>
  `var(--${cssVarIdent(tokenName)}, ${fallback})`;

const plain = (v: string | undefined): v is string => v !== undefined && !v.includes('var(');
const isLen = (v: string | undefined) => !!v && /^-?[\d.]+(px)?$/.test(v);

/** Runs every pass on `nodes` in place. */
export function applyExportPasses(
  nodes: HNode[],
  objects: Objects,
  opts: { library?: CodeLibrary; format: 'html' | 'jsx'; styling?: 'css' | 'tailwind' },
): ExportPassResult {
  const library = opts.library ?? {};
  const state: PassState = {
    objects,
    library,
    colorVars: libraryColorVarNames(library, objects),
    typographyClasses: new Map(),
    typographySlugs: new Map(),
    components: new Map(),
  };
  const texts: HElement[] = [];
  for (const el of elements(nodes)) {
    const id = el.attrs.get('data-id');
    const shape = id ? objects[id] : undefined;
    if (!shape) continue;
    markComponent(el, shape, state);
    relaxLayoutSize(el, shape, objects);
    tokenizeOwnStyle(el, shape);
    libraryColorsOwnStyle(el, shape, state);
    if (shape.type === 'text') {
      textPass(el, shape as TextShape, state);
      dropTextDefaults(el, shape as TextShape);
      texts.push(el);
    }
  }
  joinTextBoxes(texts, opts.styling === 'tailwind');
  for (const el of elements(nodes))
    if (el.name === 'svg' && !insideSvg(el)) currentColorSvg(el, state);
  return {
    typographyClasses: new Map(
      [...state.typographyClasses].map(([cls, decls]) => [cls, formatStyle(decls)]),
    ),
    components: [...state.components.values()],
  };
}

interface PassState {
  objects: Objects;
  library: CodeLibrary;
  /** Library colour id → its CSS var name (unique, never a token's). */
  colorVars: Map<string, string>;
  /** class → declarations (the typography's own values). */
  typographyClasses: Map<string, [string, string][]>;
  /** typography key (library id / token name) → class. */
  typographySlugs: Map<string, string>;
  components: Map<string, ComponentUse>;
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function markComponent(el: HElement, shape: Shape, state: PassState): void {
  const cid = shape.componentId;
  if (!cid) return;
  const comp = state.library.components?.[cid];
  // without the library a nested copy's layer name ("Text", "Icon") says little
  if (!comp && !shape.componentRoot && !shape.mainInstance) return;
  const name = (comp?.name ? joinPath(comp.path, comp.name) : '') || shape.name;
  if (!name) return;
  const variant = comp?.variantProperties?.length
    ? comp.variantProperties.map((p) => `${p.name}=${p.value}`).join(', ')
    : undefined;
  if (shape.mainInstance) {
    el.attrs.set('data-main', name);
    if (variant) el.attrs.set('data-variant', variant);
    return;
  }
  el.attrs.set('data-component', name);
  if (variant) el.attrs.set('data-variant', variant);
  const key = `${cid}|${variant ?? ''}`;
  const use = state.components.get(key);
  if (use) {
    use.count++;
    use.ids.push(shape.id);
    return;
  }
  const mainId = comp?.mainInstanceId ?? (shape.componentRoot ? shape.shapeRef : undefined);
  state.components.set(key, {
    name,
    ...(variant ? { variant } : {}),
    componentId: cid,
    ...(mainId ? { mainId } : {}),
    ...(comp?.name ? {} : { nameFromLayer: true }),
    count: 1,
    ids: [shape.id],
  });
}

// ---------------------------------------------------------------------------
// Layout sizing: fill / hug
// ---------------------------------------------------------------------------

type Sizing = 'fix' | 'fill' | 'auto';

function sizingOf(shape: Shape, axis: 'h' | 'v'): Sizing {
  let s = (axis === 'h' ? shape.layoutItemHSizing : shape.layoutItemVSizing) ?? 'fix';
  const grow = shape.type === 'text' ? (shape as TextShape).growType : undefined;
  // an auto-width text hugs both ways, an auto-height one its height
  if (grow === 'auto-width' || (grow === 'auto-height' && axis === 'v' && s !== 'fill')) s = 'auto';
  return s as Sizing;
}

const isFlex = (s: Shape | undefined) =>
  !!s && s.type === 'frame' && ((s as { layout?: string }).layout ?? s.layoutType) === 'flex';
const rowDir = (s: Shape) =>
  !((s as { layoutFlexDir?: string }).layoutFlexDir ?? 'row').startsWith('column');

/** What the relaxed sizes rely on: a length CSS knows before laying out the children. */
const definite = new WeakMap<HElement, { width: boolean; height: boolean }>();

function isDefinite(el: HElement | null, dim: 'width' | 'height'): boolean {
  if (!el) return false;
  const known = definite.get(el);
  if (known) return known[dim];
  const v = new StyleMap(el).get(dim);
  return !!v && /^[\d.]+px$/.test(v);
}

/**
 * Hugging is drawn by CSS itself (no length) only where CSS adds up the
 * box Penpot stored: a non-wrapping flex board without a border (CSS would
 * add it to the content), no child filling or rotated, whose stored size is
 * its children's sizes + margins + gaps + padding. Texts keep their px:
 * a browser measures text a hair differently than Penpot did.
 */
function canHug(el: HElement, shape: Shape, axis: 'h' | 'v', objects: Objects): boolean {
  if (!isFlex(shape)) return false;
  const style = new StyleMap(el);
  if ((style.get('flex-wrap') ?? 'nowrap') !== 'nowrap') return false;
  for (const p of ['border', 'border-top', 'border-right', 'border-bottom', 'border-left'])
    if (style.has(p)) return false;
  const kids = ((shape as { shapes?: string[] }).shapes ?? [])
    .map((id) => objects[id])
    .filter((c): c is Shape => !!c && !c.layoutItemAbsolute && !c.hidden);
  if (kids.some((c) => sizingOf(c, axis) === 'fill' || (c.rotation ?? 0) % 360 !== 0)) return false;
  const h = axis === 'h';
  const pad = (shape as { layoutPadding?: Partial<Record<string, number>> }).layoutPadding ?? {};
  const gap = (shape as { layoutGap?: { rowGap?: number; columnGap?: number } }).layoutGap ?? {};
  const along = (c: Shape) => {
    const m = (c.layoutItemMargin ?? {}) as Partial<Record<string, number>>;
    const box = shapeBox(c);
    return h ? box.width + (m.m2 ?? 0) + (m.m4 ?? 0) : box.height + (m.m1 ?? 0) + (m.m3 ?? 0);
  };
  const sizes = kids.map(along);
  const main = rowDir(shape) === h;
  const content = main
    ? sizes.reduce((a, b) => a + b, 0) +
      Math.max(0, kids.length - 1) * ((h ? gap.columnGap : gap.rowGap) ?? 0)
    : Math.max(0, ...sizes);
  const padding = h ? (pad.p2 ?? 0) + (pad.p4 ?? 0) : (pad.p1 ?? 0) + (pad.p3 ?? 0);
  const stored = h ? shapeBox(shape).width : shapeBox(shape).height;
  return Math.abs(content + padding - stored) <= 0.5;
}

/** The item is stretched across (its own `align-self`, else the board's `align-items`). */
function stretched(style: StyleMap, parentStyle: StyleMap): boolean {
  const self = style.get('align-self');
  if (self && self !== 'auto') return self === 'stretch';
  const items = parentStyle.get('align-items') ?? 'normal';
  return items === 'stretch' || items === 'normal';
}

function relaxLayoutSize(el: HElement, shape: Shape, objects: Objects): void {
  const parent = objects[shape.parentId ?? ''];
  const parentEl = el.parent;
  const mark = { width: false, height: false };
  const style = new StyleMap(el);
  for (const dim of ['width', 'height'] as const) mark[dim] = isDefinite(el, dim);
  if (
    !parent ||
    parent.id === shape.id ||
    !isFlex(parent) ||
    shape.layoutItemAbsolute ||
    parentEl?.attrs.get('data-id') !== parent.id ||
    style.get('position') === 'absolute'
  ) {
    definite.set(el, mark);
    return;
  }
  const row = rowDir(parent);
  const parentStyle = new StyleMap(parentEl);
  const wraps = (parentStyle.get('flex-wrap') ?? 'nowrap') !== 'nowrap';
  for (const axis of ['h', 'v'] as const) {
    const dim = axis === 'h' ? 'width' : 'height';
    const main = row ? axis === 'h' : axis === 'v';
    const sizing = sizingOf(shape, axis);
    const v = style.get(dim);
    if (v !== undefined && v.includes('var(')) continue;
    if (sizing === 'fill') {
      if (main) {
        if (style.get('flex') === '1') {
          // Penpot shares the free space whatever the content: no
          // content-based minimum
          style.delete(dim);
          if (!style.has(`min-${dim}`)) style.set(`min-${dim}`, '0');
          mark[dim] = isDefinite(parentEl, dim);
        }
      } else if (!wraps && isDefinite(parentEl, dim)) {
        style.delete(dim);
        style.set('align-self', 'stretch');
        mark[dim] = true;
      }
    } else if (sizing === 'auto' && canHug(el, shape, axis, objects)) {
      if (main) {
        style.delete(dim);
        style.set('flex-shrink', '0');
        mark[dim] = false;
      } else if (!stretched(style, parentStyle)) {
        // a stretched hug is as tall / wide as Penpot stored it: keep that
        style.set(dim, 'fit-content');
        mark[dim] = false;
      }
    }
  }
  style.commit();
  definite.set(el, mark);
}

// ---------------------------------------------------------------------------
// Tokens on the layer's own style
// ---------------------------------------------------------------------------

function expand4(parts: string[]): string[] | undefined {
  const [a, b = a, c = a, d = b] = parts;
  return parts.length >= 1 && parts.length <= 4 ? [a!, b!, c!, d!] : undefined;
}

function boxTokens(style: StyleMap, prop: string, slots: string[], applied: Applied): void {
  const v = style.get(prop);
  if (!plain(v) || !slots.some((s) => applied[s])) return;
  const parts = expand4(splitTopLevel(v, ' '));
  if (!parts) return;
  slots.forEach((s, i) => {
    const t = applied[s];
    if (t && isLen(parts[i])) parts[i] = cssVar(t, parts[i]!);
  });
  style.set(prop, compact4(parts));
}

function tokenizeOwnStyle(el: HElement, shape: Shape): void {
  const applied = (shape.appliedTokens ?? {}) as Applied;
  if (!Object.values(applied).some(Boolean)) return;
  const style = new StyleMap(el);
  boxTokens(style, 'border-radius', ['r1', 'r2', 'r3', 'r4'], applied);
  boxTokens(style, 'padding', ['p1', 'p2', 'p3', 'p4'], applied);
  boxTokens(style, 'margin', ['m1', 'm2', 'm3', 'm4'], applied);
  // gaps: `gap: row [column]`, or the two longhands
  const gap = style.get('gap');
  if (plain(gap) && (applied['rowGap'] || applied['columnGap'])) {
    const [r, c = r] = splitTopLevel(gap, ' ');
    const row = applied['rowGap'] && isLen(r) ? cssVar(applied['rowGap'], r!) : r!;
    const col = applied['columnGap'] && isLen(c) ? cssVar(applied['columnGap'], c!) : c!;
    style.set('gap', row === col ? row : `${row} ${col}`);
  }
  for (const [slot, prop] of [
    ['rowGap', 'row-gap'],
    ['columnGap', 'column-gap'],
    ['width', 'width'],
    ['height', 'height'],
    ['layoutItemMinW', 'min-width'],
    ['layoutItemMaxW', 'max-width'],
    ['layoutItemMinH', 'min-height'],
    ['layoutItemMaxH', 'max-height'],
    ['opacity', 'opacity'],
  ] as const) {
    const t = applied[slot];
    const v = style.get(prop);
    if (t && plain(v) && isLen(v)) style.set(prop, cssVar(t, v));
  }
  // border width: one token on every side (or the legacy key) is the `border` width
  const sides = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];
  const perSide = sides.every((s) => applied[s] && applied[s] === applied[sides[0]!])
    ? applied[sides[0]!]
    : undefined;
  const width = perSide ?? (sides.some((s) => applied[s]) ? undefined : applied['strokeWidth']);
  const borderWidth = (prop: string, token: string | undefined) => {
    const v = style.get(prop);
    if (!token || !plain(v)) return;
    const parts = splitTopLevel(v, ' ');
    if ((parts[0] ?? '').endsWith('px')) {
      parts[0] = cssVar(token, parts[0]!);
      style.set(prop, parts.join(' '));
    }
  };
  borderWidth('border', width);
  ['top', 'right', 'bottom', 'left'].forEach((side, i) =>
    borderWidth(`border-${side}`, applied[sides[i]!]),
  );
  // one shadow, nothing else in the box-shadow (an outer stroke is drawn there too)
  const shadow = style.get('box-shadow');
  const shadows = shape.shadow ?? [];
  const outerStroke = (shape.strokes ?? []).some((s) => s.strokeAlignment === 'outer');
  if (applied['shadow'] && plain(shadow) && shadows.length === 1 && !outerStroke)
    style.set('box-shadow', cssVar(applied['shadow'], shadow));
  style.commit();
}

// ---------------------------------------------------------------------------
// Library colours
// ---------------------------------------------------------------------------

/** `var(--color-<name>, value)` for a library colour the paint still matches. */
function libraryColorVar(
  state: Pick<PassState, 'library' | 'colorVars'>,
  refId: string | undefined,
  value: string,
): string | undefined {
  if (!refId) return undefined;
  const c = state.library.colors?.[refId];
  if (!c?.color || c.gradient || c.image) return undefined;
  if (hexOpacityToCss(c.color as HexColor, c.opacity ?? 1).toLowerCase() !== value.toLowerCase())
    return undefined;
  const name = state.colorVars.get(refId);
  return name ? `var(--${name}, ${value})` : undefined;
}

/** Paint value → library var, for a layer (its fills and strokes). */
function libraryPaints(
  shape: Shape,
  state: Pick<PassState, 'library' | 'colorVars'>,
): Map<string, string> {
  const out = new Map<string, string>();
  const applied = (shape.appliedTokens ?? {}) as Applied;
  if (!applied['fill'])
    for (const f of shape.fills ?? []) {
      if (!f.fillColor || f.fillColorGradient || f.fillImage) continue;
      const v = hexOpacityToCss(f.fillColor, f.fillOpacity);
      const lib = libraryColorVar(state, f.fillColorRefId, v);
      if (lib) out.set(v, lib);
    }
  if (!applied['strokeColor'])
    for (const s of shape.strokes ?? []) {
      if (!s.strokeColor) continue;
      const v = hexOpacityToCss(s.strokeColor, s.strokeOpacity);
      const lib = libraryColorVar(state, s.strokeColorRefId, v);
      if (lib) out.set(v, lib);
    }
  return out;
}

function swapColorParts(value: string, paints: Map<string, string>): string {
  return value
    .split(/,(?![^(]*\))/)
    .map((layer) =>
      splitTopLevel(layer, ' ')
        .map((p) => paints.get(p) ?? p)
        .join(' '),
    )
    .join(', ');
}

function libraryColorsOwnStyle(el: HElement, shape: Shape, state: PassState): void {
  if (!state.library.colors || shape.type === 'text') return;
  const paints = libraryPaints(shape, state);
  if (!paints.size) return;
  const style = new StyleMap(el);
  let changed = false;
  for (const prop of ['background-color', 'color']) {
    const v = style.get(prop);
    const lib = v !== undefined ? paints.get(v) : undefined;
    if (lib) {
      style.set(prop, lib);
      changed = true;
    }
  }
  for (const prop of [
    'border',
    'border-top',
    'border-right',
    'border-bottom',
    'border-left',
    'outline',
    'box-shadow',
  ]) {
    const v = style.get(prop);
    if (!plain(v)) continue;
    const next = swapColorParts(v, paints);
    if (next !== v) {
      style.set(prop, next);
      changed = true;
    }
  }
  if (changed) style.commit();
}

// ---------------------------------------------------------------------------
// One-colour SVG → currentColor
// ---------------------------------------------------------------------------

const PAINT_ATTRS = ['fill', 'stroke'];

/**
 * An `<svg>` whose every paint is one solid colour paints with
 * `currentColor`, and that colour (a library var when the layers use one)
 * becomes the svg's `color`. Same pixels; the icon takes its colour from
 * CSS, and copies of an icon in other colours become the same drawing.
 */
function currentColorSvg(svg: HElement, state: PassState): void {
  const style = new StyleMap(svg);
  if (style.has('color')) return;
  const painted: [HElement, string][] = [];
  const colors = new Set<string>();
  for (const el of elements(svg.children)) {
    if (el.name === 'svg' || el.name === 'image' || el.name === 'foreignObject') return;
    if (el.attrs.has('style') && /fill|stroke|color/.test(el.attrs.get('style')!)) return;
    for (const a of PAINT_ATTRS) {
      const v = el.attrs.get(a);
      if (v === undefined || v === 'none') continue;
      if (/url\(|currentcolor|var\(/i.test(v)) return;
      painted.push([el, a]);
      colors.add(v.toLowerCase());
    }
  }
  if (colors.size !== 1 || painted.length === 0) return;
  const color = painted[0]![0].attrs.get(painted[0]![1])!;
  for (const [el, a] of painted) el.attrs.set(a, 'currentColor');
  let value = color;
  const id = svg.attrs.get('data-id');
  const shape = id ? state.objects[id] : undefined;
  if (shape && state.library.colors) {
    for (const s of [shape, ...descendants(shape, state.objects)]) {
      const lib = libraryPaints(s, state).get(color);
      if (lib) {
        value = lib;
        break;
      }
    }
  }
  style.set('color', value);
  style.commit();
}

function descendants(shape: Shape, objects: Objects): Shape[] {
  const out: Shape[] = [];
  const visit = (id: string) => {
    const s = objects[id];
    if (!s) return;
    out.push(s);
    for (const c of (s as { shapes?: string[] }).shapes ?? []) visit(c);
  };
  for (const c of (shape as { shapes?: string[] }).shapes ?? []) visit(c);
  return out;
}

// ---------------------------------------------------------------------------
// Texts: typographies, typography-part tokens, library colours
// ---------------------------------------------------------------------------

interface LeafLike {
  typographyRefId?: string | null;
  fills?: { fillColor?: string; fillOpacity?: number; fillColorRefId?: string }[] | null;
  children?: LeafLike[];
}

function textLeaves(shape: TextShape): LeafLike[] {
  const out: LeafLike[] = [];
  const walk = (n: LeafLike) => {
    out.push(n);
    for (const c of n.children ?? []) walk(c);
  };
  if (shape.content) walk(shape.content as unknown as LeafLike);
  return out;
}

const firstFamily = (v: string) =>
  (splitTopLevel(v, ',')[0] ?? '').replace(/^["']|["']$/g, '').trim();

const FONT_PROPS = [
  'font-size',
  'font-family',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-transform',
  'font-style',
] as const;

/** What a text without the declaration draws (the converter prunes these). */
const TYPO_DEFAULTS: Record<string, string> = {
  'letter-spacing': '0px',
  'text-transform': 'none',
  'font-style': 'normal',
  'line-height': 'normal',
};

const typoNorm = (prop: string, v: string | undefined): string | undefined => {
  const x = v ?? TYPO_DEFAULTS[prop];
  if (prop === 'letter-spacing' && (x === '0' || x === 'normal')) return '0px';
  return x;
};

/**
 * A typography's declarations (all of FONT_PROPS, defaults included), in
 * the converter's spelling; `family` is the text's own `font-family` (its
 * fallback list), used when its first family is the typography's.
 */
function typographySpec(t: Partial<Typography>, family: string): Map<string, string> | undefined {
  if (!t.fontSize || !t.fontFamily) return undefined;
  if (firstFamily(family).toLowerCase() !== String(t.fontFamily).toLowerCase()) return undefined;
  const spec = new Map<string, string>([
    ['font-size', px(Number(t.fontSize))],
    ['font-family', family],
    ['font-weight', String(t.fontWeight ?? '400')],
    ['line-height', t.lineHeight !== undefined ? numText(t.lineHeight) : 'normal'],
    ['letter-spacing', `${num(Number(t.letterSpacing ?? 0))}px`],
    ['text-transform', t.textTransform || 'none'],
    ['font-style', t.fontStyle || 'normal'],
  ]);
  return spec;
}

/** The text's own font declarations as a spec (a typography token without a resolved value). */
function ownSpec(style: StyleMap): Map<string, string> | undefined {
  if (!style.get('font-size') || !style.get('font-family')) return undefined;
  return new Map(FONT_PROPS.map((p) => [p, typoNorm(p, style.get(p))!] as [string, string]));
}

/** `get` draws exactly what `spec` does (a declaration it lacks counts as its default). */
function sameFont(get: (p: string) => string | undefined, spec: Map<string, string>): boolean {
  return FONT_PROPS.every((p) => typoNorm(p, get(p)) === typoNorm(p, spec.get(p)));
}

function addClass(el: HElement, cls: string): void {
  const cur = el.attrs.get('data-ds-class');
  el.attrs.set('data-ds-class', cur ? `${cur} ${cls}` : cls);
}

/**
 * The typography's class on a text that draws exactly that typography: its
 * font declarations leave the element. The class holds the typography's own
 * values (defaults left out), so a text that differs in anything (an
 * override, a stale token) keeps its own declarations and no class.
 */
function useTypographyClass(
  el: HElement,
  style: StyleMap,
  key: string,
  name: string,
  spec: Map<string, string>,
  state: PassState,
): boolean {
  if (!sameFont((p) => style.get(p), spec)) return false;
  let cls = state.typographySlugs.get(key);
  const rule = new Map(cls ? state.typographyClasses.get(cls) : []);
  if (!cls) {
    const base = `typo-${slug(name) || 'text'}`;
    cls = base;
    for (let i = 2; state.typographyClasses.has(cls); i++) cls = `${base}-${i}`;
    state.typographySlugs.set(key, cls);
    const decls = [...spec].filter(
      ([p, v]) =>
        ['font-size', 'font-family', 'font-weight'].includes(p) ||
        typoNorm(p, v) !== TYPO_DEFAULTS[p],
    );
    state.typographyClasses.set(cls, decls);
  } else if (!sameFont((p) => rule.get(p), spec)) return false;
  for (const p of FONT_PROPS) style.delete(p);
  addClass(el, cls);
  return true;
}

/** A resolved typography token as a library typography. */
function resolvedTypography(v: unknown): Partial<Typography> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as {
    fontFamily?: string[] | string;
    fontSize?: number;
    fontWeight?: string;
    lineHeight?: number;
    letterSpacing?: number;
    textCase?: string;
  };
  if (r.fontSize === undefined || !r.fontFamily) return undefined;
  const [weight, style] = String(r.fontWeight ?? '400').split(/\s+/);
  return {
    fontFamily: Array.isArray(r.fontFamily) ? r.fontFamily[0] : r.fontFamily,
    fontSize: String(r.fontSize),
    fontWeight: weight,
    ...(style === 'italic' ? { fontStyle: 'italic' } : {}),
    ...(r.lineHeight !== undefined ? { lineHeight: String(r.lineHeight) } : {}),
    letterSpacing: String(r.letterSpacing ?? 0),
    textTransform: r.textCase && r.textCase !== 'none' ? r.textCase : 'none',
  } as Partial<Typography>;
}

function textPass(el: HElement, shape: TextShape, state: PassState): void {
  const applied = (shape.appliedTokens ?? {}) as Applied;
  const leaves = textLeaves(shape);
  const typoIds = [...new Set(leaves.map((l) => l.typographyRefId).filter(Boolean))] as string[];
  const typos = typoIds
    .map((id) => [id, state.library.typographies?.[id]] as const)
    .filter((x): x is readonly [string, Partial<Typography>] => !!x[1]);
  // leaf colour → library var
  const paints = new Map<string, string>();
  if (!applied['fill'])
    for (const l of leaves)
      for (const f of l.fills ?? []) {
        if (!f.fillColor) continue;
        const v = hexOpacityToCss(f.fillColor as HexColor, f.fillOpacity);
        const lib = libraryColorVar(state, f.fillColorRefId, v);
        if (lib) paints.set(v, lib);
      }
  const partTokens = (
    [
      ['fontSize', 'font-size'],
      ['fontWeight', 'font-weight'],
      ['fontFamily', 'font-family'],
      ['lineHeight', 'line-height'],
      ['letterSpacing', 'letter-spacing'],
      ['textCase', 'text-transform'],
      ['textDecoration', 'text-decoration'],
    ] as const
  ).filter(([slot]) => applied[slot]);
  const typoToken = applied['typography'];

  for (const inner of elements(el.children)) {
    if (inner.name !== 'p' && inner.name !== 'span') continue;
    if (!inner.attrs.has('style')) continue;
    const style = new StyleMap(inner);
    // typography: a typography token, else the library typography it matches
    const family = style.get('font-family');
    if (typoToken && inner.name === 'p' && family) {
      const resolved = resolvedTypography(state.library.tokens?.[typoToken]?.resolved);
      const spec = resolved ? typographySpec(resolved, family) : ownSpec(style);
      if (spec) useTypographyClass(inner, style, `token:${typoToken}`, typoToken, spec, state);
    } else if (!typoToken && family) {
      for (const [id, t] of typos) {
        const spec = typographySpec(t, family);
        if (spec && useTypographyClass(inner, style, id, joinPath(t.path, t.name), spec, state))
          break;
      }
    }
    for (const [slot, prop] of partTokens) {
      const v = style.get(prop);
      if (plain(v)) style.set(prop, cssVar(applied[slot]!, v));
    }
    const color = style.get('color');
    if (color !== undefined && paints.has(color)) style.set('color', paints.get(color)!);
    style.commit();
  }
}

/** Tags a browser gives no `font-weight` of their own. */
const PLAIN_TAGS = new Set([
  ...['div', 'nav', 'header', 'footer', 'main', 'section', 'article', 'aside'],
  ...['ul', 'ol', 'li', 'a', 'label', 'span', 'p'],
]);

/**
 * Without what a text has anyway: the normal weight, and the measured
 * size of an auto-width text placed by its top left corner. In a
 * layout that size stays: Penpot's is a pixel or two off the browser's, and
 * places the layers next to it.
 */
function dropTextDefaults(el: HElement, shape: TextShape): void {
  const own = new StyleMap(el);
  const styles = el.children
    .filter((c): c is HElement => c.type === 'element' && c.name === 'p')
    .map((p) => new StyleMap(p));
  if (
    shape.growType === 'auto-width' &&
    own.get('position') === 'absolute' &&
    own.has('left') &&
    own.has('top') &&
    !['right', 'bottom', 'transform', 'display'].some((p) => own.has(p)) &&
    styles.every((s) => (s.get('text-align') ?? 'left') === 'left')
  ) {
    own.delete('width');
    own.delete('height');
    own.commit();
  }
  for (let p: HElement | null = el; p; p = p.parent) if (!PLAIN_TAGS.has(p.name)) return;
  for (const s of styles) {
    if (s.get('font-weight') === '400') s.delete('font-weight');
    s.commit();
  }
}

/** The one paragraph of a text whose box can be the paragraph itself. */
function loneParagraph(el: HElement): HElement | undefined {
  const p = el.children.length === 1 ? el.children[0] : undefined;
  if (el.name !== 'div' || p?.type !== 'element' || p.name !== 'p') return undefined;
  // spans of a flex box would each be an item of their own
  if (p.children.some((c) => c.type !== 'text')) return undefined;
  const own = new StyleMap(el);
  if (new StyleMap(p).decls.some(([prop]) => own.has(prop))) return undefined;
  for (const k of p.attrs.keys()) if (k !== 'style' && el.attrs.has(k)) return undefined;
  return p;
}

/**
 * A text of one paragraph is one `<p>`, not a box around it. With CSS
 * classes a paragraph style several texts share stays apart: it is one rule
 * for all of them, whatever the size of each box.
 */
function joinTextBoxes(texts: readonly HElement[], utilities: boolean): void {
  const pairs = texts.flatMap((el) => {
    const p = loneParagraph(el);
    return p ? [{ el, p, style: p.attrs.get('style') ?? '' }] : [];
  });
  const uses = new Map<string, number>();
  for (const { style } of pairs) uses.set(style, (uses.get(style) ?? 0) + 1);
  for (const { el, p, style } of pairs) {
    if (!utilities && style && uses.get(style)! > 1) continue;
    const own = new StyleMap(el);
    for (const [prop, v] of new StyleMap(p).decls) own.set(prop, v);
    for (const [k, v] of p.attrs) if (k !== 'style') el.attrs.set(k, v);
    own.commit();
    el.name = 'p';
    el.children = p.children;
  }
}

// ---------------------------------------------------------------------------
// Repeated icons
// ---------------------------------------------------------------------------

export interface IconDefs {
  /** HTML: one hidden `<svg>` of `<symbol>`s; JSX: one component per icon. */
  defs: string;
  count: number;
  /** Definition name → its size (see {@link IconSize}). */
  sizes: Map<string, IconSize>;
}

/** The characters of an icon's definition, and of its drawing in place (a code that draws it once). */
export interface IconSize {
  def: number;
  inline: number;
}

/**
 * Names a JSX icon component must not take: React's own and common globals
 * (`function Image` would shadow the DOM constructor, `React` the import).
 */
export const RESERVED_COMPONENT_NAMES = new Set([
  'React',
  'Fragment',
  'Component',
  'PureComponent',
  'Suspense',
  'StrictMode',
  'Profiler',
  'Children',
  'Image',
  'Audio',
  'Option',
  'Text',
  'Node',
  'Element',
  'Document',
  'Window',
  'Event',
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Symbol',
  'Map',
  'Set',
  'Date',
  'Math',
  'JSON',
  'Promise',
  'Error',
  'Function',
  'Proxy',
  'Reflect',
  'Intl',
  'URL',
  'Link',
  'Head',
  'Script',
]);

const ICON_MIN_CHARS = 80;

/**
 * An `<svg>` drawn identically (viewBox, fill, children) at least twice is
 * defined once: HTML gets `<symbol id="icon-…">` + `<use href>`, JSX a
 * component `<IconName … />` (React spelling of its attributes is applied
 * later with the rest of the code). Drawings with ids (gradients, clips) keep
 * their own copy: their references would point at another copy.
 */
export function dedupeIcons(
  nodes: HNode[],
  format: 'html' | 'jsx',
  /** Names already taken (the components the code marks): an icon takes `<Name>Icon`. */
  taken: Iterable<string> = [],
): IconDefs {
  const groups = new Map<string, HElement[]>();
  for (const el of elements(nodes)) {
    if (el.name !== 'svg' || insideSvg(el) || el.children.length === 0) continue;
    const inner = el.children.map(serializeNode).join('');
    if (inner.length < ICON_MIN_CHARS || /\sid="|url\(#/.test(inner)) continue;
    const key = `${el.attrs.get('viewBox') ?? ''}|${el.attrs.get('fill') ?? ''}|${inner}`;
    const list = groups.get(key);
    if (list) list.push(el);
    else groups.set(key, [el]);
  }
  const used = new Set<string>();
  const clash = new Set([...RESERVED_COMPONENT_NAMES, ...[...taken].map(pascal)]);
  const defs: string[] = [];
  const sizes = new Map<string, IconSize>();
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const first = list[0]!;
    const inner = key.slice(key.indexOf('|', key.indexOf('|') + 1) + 1);
    const viewBox = first.attrs.get('viewBox');
    const fill = first.attrs.get('fill');
    const label = first.attrs.get('data-name') || 'icon';
    if (format === 'jsx') {
      let base = pascal(label);
      if (clash.has(base)) base = `${base}Icon`;
      let name = base;
      for (let i = 2; used.has(name) || clash.has(name); i++) name = `${base}${i}`;
      used.add(name);
      const attrs = `${viewBox ? ` viewBox="${viewBox}"` : ''}${fill ? ` fill="${fill}"` : ''}`;
      // destructured with a default: a type checker infers the props (strict TSX)
      const def = `function ${name}({ className = "", ...props }) {\n  return <svg${attrs} className={className} {...props}>${inner}</svg>;\n}`;
      defs.push(def);
      // in place: `<svg viewBox fill …>inner</svg>` instead of `<Name … />`
      sizes.set(name, {
        def: def.length,
        inline: inner.length + attrs.length + 2 * 'svg'.length - name.length + 3,
      });
      for (const el of list) {
        el.name = name;
        el.attrs.delete('viewBox');
        el.attrs.delete('fill');
        el.children = [];
        el.selfClosing = true;
      }
    } else {
      let id = `icon-${slug(label) || 'icon'}`;
      const base = id;
      for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      const def = `<symbol id="${id}"${viewBox ? ` viewBox="${viewBox}"` : ''} overflow="visible">${inner}</symbol>`;
      defs.push(def);
      // in place: the svg's children instead of its `<use>`
      sizes.set(id, { def: def.length, inline: inner.length - `<use href="#${id}" />`.length });
      for (const el of list) {
        el.children = [
          {
            type: 'element',
            name: 'use',
            attrs: new Map([['href', `#${id}`]]),
            children: [],
            selfClosing: true,
            parent: el,
          },
        ];
      }
    }
  }
  if (!defs.length) return { defs: '', count: 0, sizes };
  return {
    sizes,
    defs:
      format === 'jsx'
        ? defs.join('\n\n')
        : `<svg style="display: none" aria-hidden="true">${defs.join('')}</svg>`,
    count: defs.length,
  };
}
