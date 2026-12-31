/**
 * CSS declarations → Penpot shape attributes, for the subset the converter
 * emits (plus a few longhands an author naturally writes). Used for changed
 * declarations of existing shapes (only the groups whose text changed are
 * recomputed) and for every declaration of a new shape.
 *
 * Geometry (left/top/width/height/transform…) is NOT mapped here: it is
 * measured (see measure.ts).
 */
import { randomUUID } from 'node:crypto';
import { gradientToImageValue, pathSvgBox } from '@penpot-tools/converter';
import { gradientFillFromBackgroundImage, quoteLayer } from '@penpot-tools/html-to-penpot';
import type { Gradient } from '@penpot-tools/converter/types';
import {
  expandBox,
  findVars,
  isPercent,
  parseColor,
  parseNumber,
  parsePx,
  parseVar,
  round,
  splitTopLevel,
  substituteVars,
  type DeclMap,
} from './css.ts';
import {
  GEOMETRY_PROPS,
  INHERITED_TEXT_PROPS,
  LAYOUT_CONTAINER_PROPS,
  LAYOUT_ITEM_PROPS,
  PAINT_PROPS,
} from './dialect.ts';
import type { Rec, ShapeRec } from './shapes.ts';

export interface TokenResolver {
  /** CSS custom property name (no `--`) → CSS value, or undefined. */
  value(cssName: string): string | undefined;
  /** CSS custom property name → Penpot token name. */
  tokenName(cssName: string): string;
}

export interface MapContext {
  /** Current shape (undefined for a new one). */
  shape: ShapeRec | undefined;
  type: string;
  /** Parent's (final) layout. */
  parentLayout: 'flex' | 'grid' | null;
  /** The markup never said where the layer is: `position` left out changes nothing. */
  keepsPlace?: boolean;
  /** Parent flex direction is a row (main axis = x). */
  parentRow: boolean;
  /** Final own layout (after display changes). */
  ownLayout: 'flex' | 'grid' | null;
  /**
   * Box size, for `%` radius and gradients; `renderer`: the renderer the
   * gradients are stored for (converter `gradientInPixels`; default wasm).
   */
  size: { width: number; height: number; renderer?: 'wasm' | 'svg' };
  label: string;
  tokens: TokenResolver;
  resolveImageUrl: (id: string) => string;
  /** An image of the file by its URL (`penpot-media:<id>`): its media (id, size, type). */
  imageMeta?: (url: string) => Rec | undefined;
  errors: string[];
  warnings: string[];
}

export interface MapResult {
  attrs: Rec;
  /** appliedTokens edits: slot → token name, or null to remove. */
  tokens: Record<string, string | null>;
  /**
   * Declarations with no Penpot equivalent: skipped (warned), so the caller
   * keeps them out of the measurement too.
   */
  skipped?: string[];
  /** Its grid-row / grid-column / grid-area changed in a grid parent: the caller moves it to that cell. */
  gridCell?: boolean;
}

export type CssGroup =
  | 'fills'
  | 'stroke'
  | 'outline'
  | 'shadow'
  | 'radius'
  | 'opacity'
  | 'blend'
  | 'blur'
  | 'overflow'
  | 'layout'
  | 'gap'
  | 'padding'
  | 'grid-tracks'
  | 'item-margin'
  | 'item-minmax'
  | 'item-align'
  | 'item-z'
  | 'item-absolute'
  | 'grid-cell'
  | 'geometry'
  | 'sizing-infer'
  | 'ignore';

export const PROP_GROUP: Record<string, CssGroup> = {
  background: 'fills',
  'background-color': 'fills',
  'background-image': 'fills',
  'background-size': 'fills',
  'background-position': 'fills',
  'background-repeat': 'fills',
  border: 'stroke',
  'border-width': 'stroke',
  'border-style': 'stroke',
  'border-color': 'stroke',
  ...Object.fromEntries(
    ['top', 'right', 'bottom', 'left'].flatMap((side) =>
      ['', '-width', '-style', '-color'].map((part) => [
        `border-${side}${part}`,
        'stroke' as const,
      ]),
    ),
  ),
  'box-shadow': 'shadow',
  outline: 'outline',
  'outline-width': 'outline',
  'outline-style': 'outline',
  'outline-color': 'outline',
  'outline-offset': 'outline',
  'border-radius': 'radius',
  'border-top-left-radius': 'radius',
  'border-top-right-radius': 'radius',
  'border-bottom-right-radius': 'radius',
  'border-bottom-left-radius': 'radius',
  opacity: 'opacity',
  'mix-blend-mode': 'blend',
  filter: 'blur',
  'backdrop-filter': 'blur',
  overflow: 'overflow',
  display: 'layout',
  'flex-direction': 'layout',
  'flex-wrap': 'layout',
  'align-items': 'layout',
  'align-content': 'layout',
  'justify-content': 'layout',
  'justify-items': 'layout',
  gap: 'gap',
  'row-gap': 'gap',
  'column-gap': 'gap',
  padding: 'padding',
  'padding-top': 'padding',
  'padding-right': 'padding',
  'padding-bottom': 'padding',
  'padding-left': 'padding',
  'grid-template-columns': 'grid-tracks',
  'grid-template-rows': 'grid-tracks',
  margin: 'item-margin',
  'margin-top': 'item-margin',
  'margin-right': 'item-margin',
  'margin-bottom': 'item-margin',
  'margin-left': 'item-margin',
  'min-width': 'item-minmax',
  'max-width': 'item-minmax',
  'min-height': 'item-minmax',
  'max-height': 'item-minmax',
  'align-self': 'item-align',
  'justify-self': 'grid-cell',
  'z-index': 'item-z',
  'grid-row-start': 'grid-cell',
  'grid-row-end': 'grid-cell',
  'grid-column-start': 'grid-cell',
  'grid-column-end': 'grid-cell',
  'grid-row': 'grid-cell',
  'grid-column': 'grid-cell',
  'grid-area': 'grid-cell',
  flex: 'sizing-infer',
  'flex-grow': 'sizing-infer',
  cursor: 'ignore',
  'box-sizing': 'ignore',
};
for (const p of GEOMETRY_PROPS) if (!PROP_GROUP[p]) PROP_GROUP[p] = 'geometry';
PROP_GROUP['position'] = 'item-absolute';

/** Props whose change needs a layout measurement. */
export function isLayoutAffecting(prop: string): boolean {
  return !PAINT_PROPS.has(prop) && !isInheritOnly(prop);
}

/** Inheritable text properties: inheritance-only on anything but a text. */
export function isInheritOnly(prop: string): boolean {
  return INHERITED_TEXT_PROPS.has(prop) || prop === 'text-decoration';
}

export function isKnownProp(prop: string): boolean {
  return (
    prop in PROP_GROUP ||
    LAYOUT_CONTAINER_PROPS.has(prop) ||
    LAYOUT_ITEM_PROPS.has(prop) ||
    PAINT_PROPS.has(prop)
  );
}

const isBoxed = (t: string) => t === 'frame' || t === 'rect' || t === 'circle' || t === 'image';

/**
 * Map the declaration groups touched by `changed` from `decls` (the new
 * style). For a new shape pass every declared property as changed.
 */
export function mapDecls(changed: ReadonlySet<string>, decls: DeclMap, ctx: MapContext): MapResult {
  const res: MapResult = { attrs: {}, tokens: {} };
  const groups = new Set<CssGroup>();
  const unknown: string[] = [];
  const inheritOnly: string[] = [];
  for (const p of changed) {
    // Text styles on a board only cascade to new texts inside it (the
    // serializer's inherited-style hint); Penpot stores nothing for them.
    if (ctx.type !== 'text' && isInheritOnly(p)) {
      inheritOnly.push(p);
      continue;
    }
    const g = PROP_GROUP[p];
    if (!g) unknown.push(p);
    else groups.add(g);
  }
  if (inheritOnly.length && ctx.shape) {
    ctx.warnings.push(
      `${ctx.label}: ${inheritOnly.join(', ')} on a ${ctx.type} only styles new texts written inside it (inheritance); existing texts keep their style`,
    );
  }
  if (unknown.length) {
    // Nothing to write for them: skip, write the rest (no reason to refuse).
    res.skipped = unknown;
    ctx.warnings.push(
      `${ctx.label}: ${unknown.map((p) => (decls.has(p) ? `${p}: ${decls.get(p)}` : `${p} (removed)`)).join(', ')} skipped (no Penpot equivalent)`,
    );
  }
  const t = ctx.type;
  for (const g of groups) {
    switch (g) {
      case 'fills':
        if (t === 'text') {
          ctx.errors.push(
            `${ctx.label}: a text layer has no background in Penpot; put the background on a board around the text`,
          );
        } else if (t === 'group') {
          ctx.errors.push(`${ctx.label}: groups have no fill in Penpot; use a board`);
        } else {
          mapFills(decls, ctx, res);
          const inert = INERT_BACKGROUND.filter((p) => changed.has(p) && decls.has(p)).flatMap(
            (p) => inertBackground(p, decls),
          );
          const onImage = inert.filter((i) => i.image).map((i) => i.prop);
          if (onImage.length && ctx.shape) {
            ctx.warnings.push(
              `${ctx.label}: ${[...new Set(onImage)].join(', ')} ignored (Penpot draws an image fill covering the layer (background-size: cover) or stretched over it (100% 100%), centred, once)`,
            );
          }
          for (const i of inert.filter((x) => !x.image))
            ctx.warnings.push(
              `${ctx.label}: background-size "${i.value}" on a gradient is not supported; the gradient fills the whole shape`,
            );
        }
        break;
      case 'stroke':
        if (t === 'group') ctx.errors.push(`${ctx.label}: groups have no stroke in Penpot`);
        else mapBorder(decls, ctx, res);
        break;
      case 'shadow':
        mapShadows(decls, ctx, res);
        break;
      case 'outline':
        break; // after the border and shadow rings: it goes between them
      case 'radius':
        if (t === 'circle') {
          if (!/^50%$/.test((decls.get('border-radius') ?? '').trim())) {
            ctx.warnings.push(`${ctx.label}: border-radius of an ellipse is ignored`);
          }
        } else if (!isBoxed(t)) {
          ctx.errors.push(
            `${ctx.label}: border-radius is only supported on boards, rectangles and images`,
          );
        } else mapRadius(decls, ctx, res);
        break;
      case 'opacity': {
        const v = resolved(decls, 'opacity', ctx, res, 'opacity');
        const n =
          v === undefined ? 1 : parseNumber(v.endsWith('%') ? String(parseFloat(v) / 100) : v);
        if (n === null) ctx.errors.push(`${ctx.label}: opacity "${v}" is not a number`);
        else res.attrs['opacity'] = Math.max(0, Math.min(1, n));
        break;
      }
      case 'blend': {
        const v = decls.get('mix-blend-mode') ?? 'normal';
        res.attrs['blendMode'] = v === 'plus-lighter' ? 'normal' : v;
        break;
      }
      case 'blur':
        mapBlur(decls, ctx, res, changed);
        break;
      case 'overflow': {
        if (t !== 'frame') {
          if (t === 'group') ctx.errors.push(`${ctx.label}: use a mask to clip a group`);
          break;
        }
        const v = decls.get('overflow') ?? 'visible';
        const clip = v === 'hidden' || v === 'clip';
        res.attrs['showContent'] = !clip;
        if (ctx.shape && 'clipContent' in ctx.shape) res.attrs['clipContent'] = clip;
        break;
      }
      case 'layout':
        mapLayout(decls, ctx, res, changed);
        break;
      case 'gap':
        mapGap(decls, ctx, res);
        break;
      case 'padding':
        mapPadding(decls, ctx, res);
        break;
      case 'grid-tracks':
        mapTracks(decls, ctx, res);
        break;
      case 'item-margin':
        mapMargin(decls, ctx, res);
        break;
      case 'item-minmax':
        mapMinMax(decls, ctx, res);
        break;
      case 'item-align': {
        if (ctx.parentLayout === 'grid') {
          ctx.errors.push(
            `${ctx.label}: align-self inside a grid cell is not supported in patch mode yet`,
          );
          break;
        }
        if (ctx.parentLayout !== 'flex') {
          if (decls.has('align-self'))
            ctx.errors.push(`${ctx.label}: align-self needs a flex parent`);
          break;
        }
        const v = decls.get('align-self');
        const m = v === undefined || v === 'auto' ? null : ALIGN_SELF[v];
        if (m === undefined)
          ctx.errors.push(`${ctx.label}: align-self "${v}" has no Penpot equivalent`);
        else res.attrs['layoutItemAlignSelf'] = m;
        break;
      }
      case 'item-z': {
        const v = decls.get('z-index');
        const n = v === undefined || v === 'auto' ? 0 : parseNumber(v);
        if (n === null) ctx.errors.push(`${ctx.label}: z-index "${v}" is not a number`);
        else if (ctx.parentLayout) res.attrs['layoutItemZIndex'] = n;
        else
          ctx.errors.push(
            `${ctx.label}: z-index needs a flex/grid parent; reorder the elements instead`,
          );
        break;
      }
      case 'item-absolute': {
        const v = decls.get('position') ?? 'static';
        if (ctx.parentLayout) {
          res.attrs['layoutItemAbsolute'] = v === 'absolute' || v === 'fixed';
        } else if (v === 'static' && ctx.keepsPlace) {
          // nothing to place: it stays where it is
        } else if (ctx.shape && v !== 'absolute' && v !== 'relative' && v !== 'fixed') {
          // (a new element is placed where the flow puts it: patch.ts)
          ctx.errors.push(
            `${ctx.label}: position "${v}" in a board without layout: Penpot has no document flow, so the layer would not move; give the parent display:flex (or position the child with position:absolute and left/top)`,
          );
        }
        break;
      }
      case 'grid-cell':
        if (ctx.parentLayout === 'grid') {
          if ([...changed].some((p) => /^grid-(row|column|area)/.test(p))) res.gridCell = true;
          if (changed.has('justify-self'))
            ctx.errors.push(
              `${ctx.label}: justify-self inside a grid cell is not supported in patch mode yet`,
            );
        } else ctx.errors.push(`${ctx.label}: grid placement needs a display:grid parent`);
        break;
      case 'geometry':
        validateGeometry(changed, decls, ctx);
        // width/height tokens (the size itself is measured)
        for (const p of ['width', 'height'])
          if (changed.has(p)) {
            const v = decls.get(p);
            res.tokens[p] = v === undefined ? null : slotToken(v, ctx, p);
          }
        break;
      case 'sizing-infer':
      case 'ignore':
        break;
    }
  }
  if (groups.has('outline')) mapOutline(decls, ctx, res);
  return res;
}

// ---------------------------------------------------------------------------
// tokens
// ---------------------------------------------------------------------------

/**
 * The declaration value with var() resolved; records the token on `slot`
 * (or removes it when the value is literal).
 */
function resolved(
  decls: DeclMap,
  prop: string,
  ctx: MapContext,
  res: MapResult,
  ...slots: string[]
): string | undefined {
  const raw = decls.get(prop);
  if (raw === undefined) {
    for (const s of slots) res.tokens[s] = null;
    return undefined;
  }
  const ref = parseVar(raw);
  if (ref) {
    const name = ctx.tokens.tokenName(ref.name);
    for (const s of slots) res.tokens[s] = name;
  } else if (!findVars(raw).length) {
    for (const s of slots) res.tokens[s] = null;
  }
  return resolveVars(raw, ctx);
}

/**
 * The token a length declaration binds on its slot: the whole value is one
 * `var()` → its token; a `var()` inside a larger value (`calc(var(--s) * 2)`)
 * is used for its value only, warned (as the import does); a literal → none.
 */
function slotToken(value: string, ctx: MapContext, prop: string): string | null {
  const ref = parseVar(value);
  if (ref) return ctx.tokens.tokenName(ref.name);
  const inner = findVars(value)[0];
  if (inner)
    ctx.warnings.push(
      `${ctx.label}: ${prop} "${value}": --${inner.name} not linked (a token is linked only when it is the whole value); its value was used`,
    );
  return null;
}

export function resolveVars(
  raw: string,
  ctx: Pick<MapContext, 'tokens' | 'errors' | 'label'>,
): string {
  return substituteVars(
    raw,
    (n) => ctx.tokens.value(n),
    (n) => ctx.errors.push(`${ctx.label}: token --${n} has no value in the file and no fallback`),
  );
}

// ---------------------------------------------------------------------------
// fills
// ---------------------------------------------------------------------------

interface Fill extends Rec {
  fillColor?: string;
  fillOpacity?: number;
  fillColorGradient?: Rec;
  fillImage?: Rec;
}

const STROKE_SIDE_WIDTHS = [
  'strokeWidthTop',
  'strokeWidthRight',
  'strokeWidthBottom',
  'strokeWidthLeft',
] as const;
/** Applied-token keys of a border width: per side, plus the pre-2.19 single key. */
const STROKE_WIDTH_TOKEN_KEYS = [...STROKE_SIDE_WIDTHS, 'strokeWidth'] as const;

/**
 * Same text the converter writes for a gradient on a `box` (its own
 * `gradientToImageValue`), so an unchanged one is kept exactly.
 */
export function gradientCss(
  g: Rec,
  box?: { width: number; height: number; renderer?: 'wasm' | 'svg' },
): string {
  return gradientToImageValue(g as unknown as Gradient, box);
}

const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/**
 * A CSS gradient layer → a Penpot gradient, exactly as the import maps it
 * (html-to-penpot's `gradientFillFromBackgroundImage`, on the layer's own
 * box): angles and radii are exact on non-square boxes, `circle` stays a
 * circle. Null when the layer is not a gradient.
 */
export function parseGradient(layer: string, ctx: MapContext): Rec | null {
  const m = /^((?:linear|radial)-gradient)\(([\s\S]*)\)$/i.exec(layer.trim());
  if (!m) return null;
  // The importer reads computed styles: every colour as the browser
  // serializes it, `rgba(r, g, b, a)` (`.5`, `50%`, `rgb(r g b / a)`, hsl(),
  // hex and names normalised here, as Chromium does for the import).
  const args = splitTopLevel(m[2]!, ',').map((part) =>
    splitTopLevel(part.trim(), ' ')
      .map((tok) => {
        const c = parseColor(tok);
        if (!c) return tok;
        const h = c.hex.replace('#', '');
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
        return `rgba(${r}, ${g}, ${b}, ${round(c.alpha)})`;
      })
      .join(' '),
  );
  const fill = gradientFillFromBackgroundImage(`${m[1]}(${args.join(', ')})`, ctx.size);
  const g = fill?.fillColorGradient as Rec | undefined;
  const stops = (g?.['stops'] as Rec[] | undefined) ?? [];
  if (!g || stops.length < 2) {
    ctx.errors.push(
      `${ctx.label}: cannot read gradient "${layer.trim()}" (needs at least two colour stops)`,
    );
    return null;
  }
  const out = structuredClone(g);
  out['stops'] = (out['stops'] as Rec[]).map((st) => ({
    ...st,
    color: String(st['color']).toLowerCase(),
  }));
  return out;
}

const INERT_BACKGROUND = ['background-size', 'background-position', 'background-repeat'];

/**
 * Per-layer values that draw a layer as Penpot does (what the read-back
 * prints: `auto` / `0% 0%` / `repeat` for a gradient, which fills the box
 * whatever its position or repeat; `cover` or `100% 100%` (which set the
 * fill's keepAspectRatio) / `center` / `no-repeat` for an image). Removing
 * them or writing them changes nothing else: not warned.
 */
const NEUTRAL_GRADIENT: Record<string, RegExp> = {
  'background-size': /^(auto|auto auto|cover|100%|100% 100%)$/,
  'background-position': /.*/,
  'background-repeat': /.*/,
};
const NEUTRAL_IMAGE: Record<string, RegExp> = {
  'background-size': /^(cover|100% 100%)$/,
  'background-position': /^(center|center center|50% 50%)$/,
  'background-repeat': /^(no-repeat|no-repeat no-repeat)$/,
};

/**
 * The per-layer values of `prop` that do not draw as Penpot does, each with
 * whether its layer is an image (`url()`) or a gradient (which always fills
 * the whole layer).
 */
function inertBackground(
  prop: string,
  decls: DeclMap,
): Array<{ prop: string; value: string; image: boolean }> {
  const images = splitTopLevel(
    decls.get('background-image') ?? decls.get('background') ?? '',
    ',',
  ).map((l) => /url\(/i.test(l));
  return splitTopLevel(decls.get(prop)!, ',').flatMap((v, i) => {
    const image = images.length ? images[i % images.length]! : false;
    const re = (image ? NEUTRAL_IMAGE : NEUTRAL_GRADIENT)[prop]!;
    const value = v.trim().replace(/\s+/g, ' ');
    return re.test(value.toLowerCase()) ? [] : [{ prop, value, image }];
  });
}

/** CSS background layers, top first, as Penpot fills (bottom first). */
function mapFills(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  const current = ((ctx.shape?.['fills'] as Fill[] | undefined) ?? []).slice();
  const layers: string[] = [];
  let colorLayer: string | undefined;
  let colorRaw: string | undefined;
  const bg = decls.get('background');
  if (bg !== undefined) {
    const parts = splitTopLevel(bg, ',').map((s) => s.trim());
    const last = parts[parts.length - 1]!;
    const lastToks = splitTopLevel(last, ' ');
    // `background: <image> <color>` or `background: <color>`
    const colorTok = lastToks.find(
      (tk) => parseColor(resolveVars(tk, ctx)) || tk.startsWith('var('),
    );
    if (colorTok && !/gradient\(|url\(/.test(colorTok)) {
      colorRaw = colorTok;
      const rest = lastToks.filter((tk) => tk !== colorTok).join(' ');
      parts[parts.length - 1] = rest;
    }
    for (const p of parts) if (p) layers.push(p);
  }
  const img = decls.get('background-image');
  if (img !== undefined && img !== 'none') {
    for (const p of splitTopLevel(img, ',')) if (p.trim()) layers.push(p.trim());
  }
  const bc = decls.get('background-color');
  if (bc !== undefined) colorRaw = bc;
  if (colorRaw !== undefined) colorLayer = colorRaw;

  const fills: Fill[] = [];
  let token: string | null = null;
  let colorFill: Fill | undefined;
  if (colorLayer !== undefined) {
    const ref = parseVar(colorLayer);
    if (ref) token = ctx.tokens.tokenName(ref.name);
    const c = parseColor(resolveVars(colorLayer, ctx));
    if (!c) ctx.errors.push(`${ctx.label}: background colour "${colorLayer}" is not a colour`);
    else if (!(c.alpha === 0 && colorLayer.trim() === 'transparent')) {
      colorFill = { fillColor: c.hex, fillOpacity: round(c.alpha) };
    }
  }
  // CSS lists the top layer first, the colour under every layer; Penpot
  // paints `fills[0]` on top too (its renderer draws the list reversed).
  const sizes = splitTopLevel(decls.get('background-size') ?? '', ',').map((v) =>
    v.trim().replace(/\s+/g, ' ').toLowerCase(),
  );
  // Penpot draws an image fill covering the box ("xMidYMid slice") when it
  // keeps its aspect ratio and stretched ("none") when not: `cover` /
  // `100% 100%` pick one; any other value leaves it as it is.
  const keepRatio = (i: number): boolean | undefined => {
    const v = sizes.length ? sizes[i % sizes.length] : undefined;
    return v === 'cover' ? true : v === '100% 100%' ? false : undefined;
  };
  for (const [index, layer] of layers.entries()) {
    const l = resolveVars(layer, ctx);
    const u = /^url\(\s*['"]?([^'")]*)['"]?\s*\)/.exec(l);
    if (u) {
      const url = u[1]!;
      const found = current.find(
        (f) => f.fillImage && ctx.resolveImageUrl(String((f.fillImage as Rec)['id'])) === url,
      );
      if (!found) {
        const meta = ctx.imageMeta?.(url);
        if (meta) {
          const cover = keepRatio(index) ?? false;
          fills.push({ fillImage: { ...meta, keepAspectRatio: cover }, fillOpacity: 1 });
          continue;
        }
        ctx.errors.push(
          `${ctx.label}: background image "${url}" is not an image of this file; use url(penpot-media:<id>) (write_markup uploads data:, file and http(s) images itself; upload_media uploads files)`,
        );
        continue;
      }
      const keep = keepRatio(index);
      const fillImage =
        keep === undefined || Boolean((found.fillImage as Rec)['keepAspectRatio']) === keep
          ? found.fillImage!
          : { ...found.fillImage!, keepAspectRatio: keep };
      fills.push({ fillImage, fillOpacity: found.fillOpacity ?? 1 });
      continue;
    }
    const keep = current.find(
      (f) => f.fillColorGradient && norm(gradientCss(f.fillColorGradient, ctx.size)) === norm(l),
    );
    if (keep) {
      fills.push(structuredClone(keep));
      continue;
    }
    const gradientLayer = /^(repeating-)?(linear|radial)-gradient\(/i.test(l.trim());
    // Penpot draws a gradient once: `repeating-*` keeps its first period, as the import.
    if (/^repeating-/i.test(l.trim()))
      ctx.warnings.push(
        `${ctx.label}: ${l.trim().split('(')[0]} is not supported by Penpot; drawn once, not repeated`,
      );
    const g = gradientLayer ? parseGradient(l.trim().replace(/^repeating-/i, ''), ctx) : null;
    if (g) {
      const stops = g['stops'] as Rec[];
      // The converter encodes extra solid fills as `linear-gradient(c, c)`.
      if (
        stops.length === 2 &&
        stops[0]!['color'] === stops[1]!['color'] &&
        stops[0]!['opacity'] === stops[1]!['opacity'] &&
        !/deg|to /.test(l)
      ) {
        fills.push({
          fillColor: stops[0]!['color'] as string,
          fillOpacity: stops[0]!['opacity'] as number,
        });
      } else fills.push({ fillColorGradient: g, fillOpacity: 1 });
      continue;
    }
    if (gradientLayer) continue; // unreadable: `parseGradient` reported it
    const c = parseColor(l);
    if (c) fills.push({ fillColor: c.hex, fillOpacity: round(c.alpha) });
    else
      // conic-gradient(), image-set()…: dropped, the other layers written (as the import)
      ctx.warnings.push(
        `${ctx.label}: background layer "${quoteLayer(layer)}" is not supported (only linear/radial gradients): dropped`,
      );
  }
  if (colorFill) fills.push(colorFill);
  // Keep library colour refs of fills whose colour did not change.
  const out = fills.map((f, i) => {
    const cur = current[i];
    if (
      cur &&
      f.fillColor &&
      cur.fillColor?.toLowerCase() === f.fillColor &&
      (cur.fillOpacity ?? 1) === (f.fillOpacity ?? 1)
    ) {
      return structuredClone(cur);
    }
    return f;
  });
  res.attrs['fills'] = out;
  res.tokens['fill'] = token && fills.length === 1 ? token : null;
}

// ---------------------------------------------------------------------------
// strokes, shadows
// ---------------------------------------------------------------------------

const STROKE_STYLE: Record<string, string> = {
  solid: 'solid',
  dashed: 'dashed',
  dotted: 'dotted',
  double: 'solid',
};

const SIDE_NAMES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_STYLES = /^(solid|dashed|dotted|double|none|hidden|groove|ridge|inset|outset)$/;

interface BorderSide {
  width: number;
  style: string;
  color: { hex: string; alpha: number } | null;
  widthRaw?: string;
  colorRaw?: string;
}

/** 1–4 values for top, right, bottom, left (the CSS box shorthand rule). */
function boxValues(v: string): [string, string, string, string] {
  const t = splitTopLevel(v.trim(), ' ');
  const [a, b = a, c = a, d = b] = t as [string, string?, string?, string?];
  return [a, b!, c!, d!];
}

/**
 * The four CSS border sides an element's declarations give, in declaration
 * order (`border`, `border-width/style/color`, `border-<side>` and its
 * longhands), or null when it declares no border at all.
 */
function borderSides(decls: DeclMap, ctx: MapContext): BorderSide[] | null {
  const sides: BorderSide[] = SIDE_NAMES.map(() => ({ width: 3, style: 'none', color: null }));
  // CSS initial values: medium (3px) width, style none, colour currentColor;
  // a shorthand resets what it omits.
  const setWidth = (i: number, raw: string) => {
    const px = parsePx(resolveVars(raw, ctx));
    if (px === null) ctx.errors.push(`${ctx.label}: cannot read border width "${raw}"`);
    else {
      sides[i]!.width = px;
      sides[i]!.widthRaw = raw;
    }
  };
  const setStyle = (i: number, raw: string) => {
    const r = resolveVars(raw, ctx);
    if (!BORDER_STYLES.test(r)) ctx.errors.push(`${ctx.label}: cannot read border style "${raw}"`);
    else sides[i]!.style = r;
  };
  const setColor = (i: number, raw: string) => {
    const c = parseColor(resolveVars(raw, ctx));
    if (!c) ctx.errors.push(`${ctx.label}: cannot read border colour "${raw}"`);
    else {
      sides[i]!.color = c;
      sides[i]!.colorRaw = raw;
    }
  };
  const shorthand = (i: number, v: string) => {
    sides[i] = { width: 3, style: 'none', color: null };
    for (const tk of splitTopLevel(v.trim(), ' ')) {
      const r = resolveVars(tk, ctx);
      if (parsePx(r) !== null) setWidth(i, tk);
      else if (BORDER_STYLES.test(r)) sides[i]!.style = r;
      else if (parseColor(r)) setColor(i, tk);
      else ctx.errors.push(`${ctx.label}: cannot read border part "${tk}"`);
    }
  };
  let any = false;
  for (const [prop, v] of decls) {
    if (prop === 'border') {
      any = true;
      for (let i = 0; i < 4; i++) shorthand(i, v);
    } else if (prop === 'border-width' || prop === 'border-style' || prop === 'border-color') {
      any = true;
      const vals = boxValues(v);
      for (let i = 0; i < 4; i++) {
        if (prop === 'border-width') setWidth(i, vals[i]!);
        else if (prop === 'border-style') setStyle(i, vals[i]!);
        else setColor(i, vals[i]!);
      }
    } else {
      const m = /^border-(top|right|bottom|left)(?:-(width|style|color))?$/.exec(prop);
      if (!m) continue;
      any = true;
      const i = SIDE_NAMES.indexOf(m[1] as (typeof SIDE_NAMES)[number]);
      if (!m[2]) shorthand(i, v);
      else if (m[2] === 'width') setWidth(i, v);
      else if (m[2] === 'style') setStyle(i, v);
      else setColor(i, v);
    }
  }
  return any ? sides : null;
}

/**
 * CSS borders → the first (inner/center) stroke, as the import does: one
 * stroke; uniform widths in `strokeWidth`, differing ones in Penpot's
 * per-side `strokeWidthTop/Right/Bottom/Left` (`strokeWidth` = the top).
 * One colour and style per stroke: the widest drawn side's.
 *
 * A stroke is only removed when the markup says so: every border declaration
 * gone, or every side `none`/`hidden`. A 0px border keeps its stroke (Penpot
 * draws nothing, but the colour/style are data).
 */
function mapBorder(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  const strokes = ((ctx.shape?.['strokes'] as Rec[] | undefined) ?? []).map((s) =>
    structuredClone(s),
  );
  const first = strokes[0];
  const firstIsBorder = first && first['strokeAlignment'] !== 'outer';
  const sides = borderSides(decls, ctx);
  const drawn = sides?.filter((s) => s.style !== 'none' && s.style !== 'hidden') ?? [];
  if (!sides || drawn.length === 0) {
    if (firstIsBorder) strokes.shift();
    res.attrs['strokes'] = strokes;
    res.tokens['strokeColor'] = null;
    for (const k of STROKE_WIDTH_TOKEN_KEYS) res.tokens[k] = null;
    return;
  }
  const widths = sides.map((s) => (s.style === 'none' || s.style === 'hidden' ? 0 : s.width));
  const main = drawn.reduce((a, b) => (b.width > a.width ? b : a));
  if (drawn.some((s) => s.style !== main.style || s.color?.hex !== main.color?.hex))
    ctx.warnings.push(
      `${ctx.label}: border sides differ in colour/style; Penpot has one per stroke, the widest side's is used`,
    );
  if (main.style !== 'solid' && !STROKE_STYLE[main.style])
    ctx.warnings.push(`${ctx.label}: border style "${main.style}" drawn as solid`);
  const base: Rec = firstIsBorder ? first! : { strokeAlignment: 'inner' };
  const uniform = widths.every((w) => w === widths[0]);
  const stroke: Rec = {
    ...base,
    strokeWidth: widths[0],
    strokeStyle: STROKE_STYLE[main.style] ?? 'solid',
    strokeColor: main.color?.hex ?? (base['strokeColor'] as string | undefined) ?? '#000000',
    strokeOpacity: main.color
      ? round(main.color.alpha)
      : ((base['strokeOpacity'] as number | undefined) ?? 1),
  };
  const hadSides = STROKE_SIDE_WIDTHS.some((k) => base[k] !== undefined);
  if (!uniform || hadSides) STROKE_SIDE_WIDTHS.forEach((k, i) => (stroke[k] = widths[i]));
  if (main.color) {
    const cur = firstIsBorder ? String(first!['strokeColor'] ?? '').toLowerCase() : '';
    if (cur !== main.color.hex) {
      delete stroke['strokeColorRefId'];
      delete stroke['strokeColorRefFile'];
    }
    delete stroke['strokeColorGradient'];
    delete stroke['strokeImage'];
  }
  if (firstIsBorder) strokes[0] = stroke;
  else strokes.unshift(stroke);
  res.attrs['strokes'] = strokes;
  const cref = main.colorRaw ? parseVar(main.colorRaw) : null;
  res.tokens['strokeColor'] = cref ? ctx.tokens.tokenName(cref.name) : null;
  // Penpot ≥ 2.19 keys border-width tokens per side (as the import does);
  // the old single `strokeWidth` key is dropped.
  res.tokens['strokeWidth'] = null;
  STROKE_SIDE_WIDTHS.forEach((k, i) => {
    const ref = sides[i]!.widthRaw ? parseVar(sides[i]!.widthRaw!) : null;
    res.tokens[k] = ref && widths[i]! > 0 ? ctx.tokens.tokenName(ref.name) : null;
  });
}

// ---------------------------------------------------------------------------
// colour-only overrides
// ---------------------------------------------------------------------------

const BORDER_COLOR = /^border(-(top|right|bottom|left))?-color$/;

/** Layers whose CSS `color` is their paint (an icon's `currentColor`). */
const VECTOR_TYPES = new Set(['path', 'bool']);

/**
 * Colour-only declarations on an existing layer (a component override):
 * `border-color` alone recolours its stroke, `background-color` alone its
 * colour fill, `color` on a vector both, and nothing else changes (width,
 * style, alignment, caps, gradients and other fills are kept). A CSS reading
 * would drop the stroke (`border-style` defaults to none) and every other
 * background layer, which is never what an override means.
 *
 * Returns the props it consumed (the rest go to `mapDecls`).
 */
export function mapColorOnly(decls: DeclMap, ctx: MapContext, res: MapResult): Set<string> {
  const used = new Set<string>();
  const shape = ctx.shape;
  if (!shape) return used;
  const props = [...decls.keys()];
  const strokeProps = props.filter((p) => PROP_GROUP[p] === 'stroke');
  const fillProps = props.filter((p) => PROP_GROUP[p] === 'fills');
  const color = VECTOR_TYPES.has(ctx.type) ? decls.get('color') : undefined;
  if (color !== undefined) used.add('color');

  // stroke
  let strokeRaw: string | undefined;
  if (strokeProps.length && strokeProps.every((p) => BORDER_COLOR.test(p))) {
    const sides: Array<string | undefined> = [undefined, undefined, undefined, undefined];
    for (const p of strokeProps) {
      const v = decls.get(p)!;
      const m = /^border-(top|right|bottom|left)-color$/.exec(p);
      if (m) sides[SIDE_NAMES.indexOf(m[1] as (typeof SIDE_NAMES)[number])] = v;
      else boxValues(v).forEach((x, i) => (sides[i] = x));
      used.add(p);
    }
    const given = sides.filter((s): s is string => s !== undefined);
    if (new Set(given.map((s) => s.trim().toLowerCase())).size > 1)
      ctx.warnings.push(
        `${ctx.label}: border sides differ in colour; Penpot has one per stroke, the first one's is used`,
      );
    strokeRaw = given[0];
  } else if (!strokeProps.length && color !== undefined) strokeRaw = color;
  if (strokeRaw !== undefined) {
    const strokes = ((shape['strokes'] as Rec[] | undefined) ?? []).map((s) => structuredClone(s));
    let i = strokes.findIndex((s) => s['strokeAlignment'] !== 'outer');
    if (i < 0 && strokes.length) i = 0;
    const c = parseColor(resolveVars(strokeRaw, ctx));
    if (!c) ctx.errors.push(`${ctx.label}: cannot read colour "${strokeRaw}"`);
    else if (i < 0) {
      if (strokeProps.length)
        ctx.warnings.push(
          `${ctx.label}: ${strokeProps.join(', ')} ignored: the layer has no stroke (write border: <width> <style> <colour> to add one)`,
        );
    } else {
      strokes[i] = recolor(strokes[i]!, 'stroke', c);
      res.attrs['strokes'] = strokes;
      const ref = parseVar(strokeRaw);
      res.tokens['strokeColor'] = ref ? ctx.tokens.tokenName(ref.name) : null;
    }
  }

  // fill: the colour layer is the bottom one (the last of Penpot's fills)
  let fillRaw: string | undefined;
  if (fillProps.length === 1 && fillProps[0] === 'background-color') {
    fillRaw = decls.get('background-color');
    used.add('background-color');
  } else if (!fillProps.length && color !== undefined) {
    const solid = ((shape['fills'] as Fill[] | undefined) ?? []).some((f) => isSolid(f));
    if (solid) fillRaw = color;
  }
  if (fillRaw !== undefined) {
    const fills = ((shape['fills'] as Fill[] | undefined) ?? []).map((f) => structuredClone(f));
    const c = parseColor(resolveVars(fillRaw, ctx));
    if (!c) ctx.errors.push(`${ctx.label}: background colour "${fillRaw}" is not a colour`);
    else {
      let i = -1;
      for (let k = fills.length - 1; k >= 0; k--)
        if (isSolid(fills[k]!)) {
          i = k;
          break;
        }
      const transparent = c.alpha === 0 && fillRaw.trim() === 'transparent';
      if (i < 0) {
        if (!transparent) fills.push({ fillColor: c.hex, fillOpacity: round(c.alpha) });
      } else if (transparent) fills.splice(i, 1);
      else fills[i] = recolor(fills[i]!, 'fill', c) as Fill;
      res.attrs['fills'] = fills;
      const ref = parseVar(fillRaw);
      if (ref && fills.length !== 1)
        ctx.warnings.push(
          `${ctx.label}: --${ref.name} not linked: the layer has ${fills.length} fills (Penpot links a colour token to a single fill); the value was used`,
        );
      res.tokens['fill'] = ref && fills.length === 1 ? ctx.tokens.tokenName(ref.name) : null;
    }
  }
  return used;
}

const isSolid = (f: Rec) => !f['fillColorGradient'] && !f['fillImage'];

/** A stroke / fill with a new colour; a library colour ref goes when it changed. */
function recolor(p: Rec, kind: 'stroke' | 'fill', c: { hex: string; alpha: number }): Rec {
  const out = { ...p };
  const cur = String(p[`${kind}Color`] ?? '').toLowerCase();
  out[`${kind}Color`] = c.hex;
  out[`${kind}Opacity`] = round(c.alpha);
  if (cur !== c.hex) {
    delete out[`${kind}ColorRefId`];
    delete out[`${kind}ColorRefFile`];
  }
  delete out[`${kind}ColorGradient`];
  delete out[kind === 'stroke' ? 'strokeImage' : 'fillImage'];
  return out;
}

interface ParsedShadow {
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: { hex: string; alpha: number };
}

function parseShadow(entry: string, ctx: MapContext): ParsedShadow | null {
  const toks = splitTopLevel(resolveVars(entry.trim(), ctx), ' ');
  let inset = false;
  const nums: number[] = [];
  let color: ParsedShadow['color'] | null = null;
  for (const tk of toks) {
    if (tk === 'inset') inset = true;
    else if (parsePx(tk) !== null) nums.push(parsePx(tk)!);
    else {
      const c = parseColor(tk);
      if (c) color = c;
      else {
        ctx.errors.push(`${ctx.label}: cannot read box-shadow part "${tk}"`);
        return null;
      }
    }
  }
  if (nums.length < 2) {
    ctx.errors.push(`${ctx.label}: box-shadow "${entry}" needs at least x and y offsets`);
    return null;
  }
  return {
    inset,
    x: nums[0]!,
    y: nums[1]!,
    blur: nums[2] ?? 0,
    spread: nums[3] ?? 0,
    color: color ?? { hex: '#000000', alpha: 1 },
  };
}

/**
 * `outline` → an `outer` stroke, as the import makes it (html-to-penpot
 * `visual/strokes.ts`): right after the border (the first stroke when it is
 * inner / center), else first; an `outline-offset` cannot be expressed
 * (warned, drawn on the edge). The read-back prints it as Penpot stores it:
 * the first stroke when outer is a `box-shadow` ring, a later one a
 * `data-strokes` entry. The editable markup never prints `outline`, so it is
 * always a stroke to add. A text's or group's outline is skipped (a text's
 * stroke follows its glyphs, a group has none).
 */
function mapOutline(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  const props = [...decls.keys()].filter((p) => p.startsWith('outline'));
  const sent = props.map((p) => `${p}: ${decls.get(p)}`).join('; ');
  if (ctx.type === 'text' || ctx.type === 'group') {
    res.skipped = [...(res.skipped ?? []), ...props];
    ctx.warnings.push(
      ctx.type === 'text'
        ? `${ctx.label}: ${sent} skipped: a text's stroke follows its letters in Penpot, not its box; put the outline on a board around the text`
        : `${ctx.label}: ${sent} skipped: a group has no stroke in Penpot; use a board`,
    );
    return;
  }
  let width = 3; // medium
  let style = 'none';
  let color: { hex: string; alpha: number } | null = null;
  let colorRaw: string | undefined;
  const setColor = (raw: string) => {
    const c = parseColor(resolveVars(raw, ctx));
    if (!c) ctx.errors.push(`${ctx.label}: cannot read outline colour "${raw}"`);
    else {
      color = c;
      colorRaw = raw;
    }
  };
  for (const [prop, v] of decls) {
    if (prop === 'outline') {
      width = 3;
      style = 'none';
      color = null;
      colorRaw = undefined;
      for (const tk of splitTopLevel(v.trim(), ' ')) {
        const r = resolveVars(tk, ctx);
        if (parsePx(r) !== null) width = parsePx(r)!;
        else if (BORDER_STYLES.test(r) || r === 'auto') style = r === 'auto' ? 'solid' : r;
        else if (parseColor(r)) setColor(tk);
        else ctx.errors.push(`${ctx.label}: cannot read outline part "${tk}"`);
      }
    } else if (prop === 'outline-width') {
      const px = parsePx(resolveVars(v, ctx));
      if (px === null) ctx.errors.push(`${ctx.label}: cannot read outline width "${v}"`);
      else width = px;
    } else if (prop === 'outline-style') style = resolveVars(v, ctx).trim();
    else if (prop === 'outline-color') setColor(v);
  }
  const offset = parsePx(resolveVars(decls.get('outline-offset') ?? '0px', ctx)) ?? 0;
  const c = color as { hex: string; alpha: number } | null;
  if (style === 'none' || style === 'hidden' || width <= 0 || (c && c.alpha === 0)) return;
  if (offset !== 0)
    ctx.warnings.push(
      `${ctx.label}: outline-offset ${offset}px is not supported; outline drawn on the edge`,
    );
  if (!STROKE_STYLE[style] && style !== 'solid')
    ctx.warnings.push(`${ctx.label}: outline style "${style}" drawn as solid`);
  const strokes = (
    (res.attrs['strokes'] as Rec[] | undefined) ??
    ((ctx.shape?.['strokes'] as Rec[] | undefined) ?? []).map((s) => structuredClone(s))
  ).slice();
  const at = strokes[0] && strokes[0]['strokeAlignment'] !== 'outer' ? 1 : 0;
  strokes.splice(at, 0, {
    strokeAlignment: 'outer',
    strokeWidth: width,
    strokeStyle: STROKE_STYLE[style] ?? 'solid',
    // currentColor: the CSS colour, else black
    strokeColor: c?.hex ?? parseColor(resolveVars(decls.get('color') ?? '', ctx))?.hex ?? '#000000',
    strokeOpacity: c ? round(c.alpha) : 1,
  });
  res.attrs['strokes'] = strokes;
  const ref = colorRaw ? parseVar(colorRaw) : null;
  if (ref) {
    if (at === 0 && res.tokens['strokeColor'] === undefined)
      res.tokens['strokeColor'] = ctx.tokens.tokenName(ref.name);
    else
      ctx.warnings.push(
        `${ctx.label}: outline colour ${colorRaw}: written as its value; Penpot links a stroke colour token to the first stroke only (here the border)`,
      );
  }
}

function mapShadows(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  const v = decls.get('box-shadow');
  const entries =
    v === undefined || v === 'none'
      ? []
      : splitTopLevel(v, ',')
          .map((s) => s.trim())
          .filter(Boolean);
  const parsed = entries.map((e) => parseShadow(e, ctx)).filter((s): s is ParsedShadow => !!s);
  const strokes = ((ctx.shape?.['strokes'] as Rec[] | undefined) ?? []).map((s) =>
    structuredClone(s),
  );
  const outerFirst = strokes[0] && strokes[0]['strokeAlignment'] === 'outer';
  const isRing = (s: ParsedShadow) =>
    !s.inset && s.x === 0 && s.y === 0 && s.blur === 0 && s.spread > 0;
  // The converter appends an outer stroke as the last `0 0 0 Npx color`.
  let ring: ParsedShadow | undefined;
  if (outerFirst || (!ctx.shape && !decls.has('border'))) {
    const last = parsed[parsed.length - 1];
    if (last && isRing(last)) ring = parsed.pop();
  }
  if (outerFirst || ring) {
    if (ring) {
      const base = outerFirst ? strokes[0]! : { strokeAlignment: 'outer', strokeStyle: 'solid' };
      const s: Rec = {
        ...base,
        strokeWidth: ring.spread,
        strokeColor: ring.color.hex,
        strokeOpacity: round(ring.color.alpha),
      };
      if (outerFirst) strokes[0] = s;
      else strokes.unshift(s);
    } else strokes.shift();
    res.attrs['strokes'] = strokes;
  }
  const current = (ctx.shape?.['shadow'] as Rec[] | undefined) ?? [];
  const visible = current.filter((s) => !s['hidden']);
  const out: Rec[] = [];
  let vi = 0;
  const make = (p: ParsedShadow, base?: Rec): Rec => ({
    ...base,
    id: (base?.['id'] as string | undefined) ?? randomUUID(),
    style: p.inset ? 'inner-shadow' : 'drop-shadow',
    offsetX: p.x,
    offsetY: p.y,
    blur: p.blur,
    spread: p.spread,
    hidden: false,
    color: {
      ...((base?.['color'] as Rec | undefined) ?? {}),
      color: p.color.hex,
      opacity: round(p.color.alpha),
    },
  });
  for (const s of current) {
    if (s['hidden']) {
      out.push(structuredClone(s));
      continue;
    }
    const p = parsed[vi++];
    if (p) out.push(make(p, structuredClone(s)));
  }
  for (; vi < parsed.length; vi++) out.push(make(parsed[vi]!));
  // Drop colour refs that no longer match.
  for (const s of out) {
    const c = s['color'] as Rec;
    const old = current.find((x) => x['id'] === s['id']);
    if (old && (old['color'] as Rec)?.['color'] !== c['color']) {
      delete c['refId'];
      delete c['refFile'];
    }
  }
  if (visible.length !== 0 || out.length !== 0) res.attrs['shadow'] = out;
}

// ---------------------------------------------------------------------------
// radius, blur
// ---------------------------------------------------------------------------

function mapRadius(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  const min = Math.min(ctx.size.width, ctx.size.height);
  const toPx = (v: string): number | null => {
    const r = resolveVars(v, ctx);
    if (isPercent(r)) return Math.min((parseFloat(r) / 100) * min * 2, min / 2) || 0;
    return parsePx(r);
  };
  const vals: [number, number, number, number] = [0, 0, 0, 0];
  const raw = decls.get('border-radius');
  const slots = ['r1', 'r2', 'r3', 'r4'] as const;
  if (raw !== undefined) {
    if (raw.includes('/')) {
      ctx.errors.push(`${ctx.label}: elliptical border-radius "${raw}" has no Penpot equivalent`);
      return;
    }
    const box = expandBox(raw);
    if (!box) {
      ctx.errors.push(`${ctx.label}: cannot read border-radius "${raw}"`);
      return;
    }
    // CSS order: top-left, top-right, bottom-right, bottom-left = r1..r4
    box.forEach((b, i) => {
      const n = toPx(b);
      if (n === null) ctx.errors.push(`${ctx.label}: border-radius "${b}" must be px, rem or %`);
      else vals[i] = n;
      res.tokens[slots[i]!] = slotToken(b, ctx, 'border-radius');
    });
  } else for (const s of slots) res.tokens[s] = null;
  const longhands: Array<[string, number]> = [
    ['border-top-left-radius', 0],
    ['border-top-right-radius', 1],
    ['border-bottom-right-radius', 2],
    ['border-bottom-left-radius', 3],
  ];
  for (const [p, i] of longhands) {
    const v = decls.get(p);
    if (v === undefined) continue;
    const n = toPx(v);
    if (n === null) ctx.errors.push(`${ctx.label}: ${p} "${v}" must be px, rem or %`);
    else vals[i] = n;
    res.tokens[slots[i]!] = slotToken(v, ctx, p);
  }
  slots.forEach((s, i) => (res.attrs[s] = round(vals[i]!, 2)));
}

/**
 * `filter` → `blur`, `backdrop-filter` → `backgroundBlur`. A file older than
 * Penpot 2.19 keeps the second as a `blur` of type `background-blur`: it moves
 * to its own attribute, as Penpot's migration does.
 */
function mapBlur(
  decls: DeclMap,
  ctx: MapContext,
  res: MapResult,
  changed: ReadonlySet<string>,
): void {
  const stored = ctx.shape?.['blur'] as Rec | undefined;
  const old = stored?.['type'] === 'background-blur' ? stored : undefined;
  const one = (prop: string, attr: string, type: string, cur: Rec | undefined) => {
    if (!changed.has(prop) && !old) return;
    const v = decls.get(prop);
    if (v === undefined || v === 'none') {
      if (ctx.shape?.[attr] && !cur?.['hidden']) res.attrs[attr] = null;
      return;
    }
    const m = /^blur\(\s*([^)]+)\)$/.exec(resolveVars(v, ctx).trim());
    const value = m ? parsePx(m[1]) : null;
    if (value === null) {
      ctx.errors.push(`${ctx.label}: ${prop} "${v}" — only blur(Npx) has a Penpot equivalent`);
      return;
    }
    res.attrs[attr] = { ...cur, id: cur?.['id'] ?? randomUUID(), type, value, hidden: false };
  };
  one('filter', 'blur', 'layer-blur', old ? undefined : stored);
  one(
    'backdrop-filter',
    'backgroundBlur',
    'background-blur',
    (ctx.shape?.['backgroundBlur'] as Rec | undefined) ?? old,
  );
}

// ---------------------------------------------------------------------------
// layout container
// ---------------------------------------------------------------------------

const ALIGN: Record<string, string> = {
  'flex-start': 'start',
  start: 'start',
  left: 'start',
  normal: 'start',
  center: 'center',
  'flex-end': 'end',
  end: 'end',
  right: 'end',
  stretch: 'stretch',
};
const JUSTIFY: Record<string, string> = {
  ...ALIGN,
  'space-between': 'space-between',
  'space-around': 'space-around',
  'space-evenly': 'space-evenly',
};
const ALIGN_SELF: Record<string, string> = {
  'flex-start': 'start',
  start: 'start',
  center: 'center',
  'flex-end': 'end',
  end: 'end',
  stretch: 'stretch',
};

/** Final layout type a declaration map implies for a frame. */
export function layoutFromDecls(decls: DeclMap): 'flex' | 'grid' | null {
  const d = decls.get('display');
  if (d === 'flex' || d === 'inline-flex') return 'flex';
  if (d === 'grid' || d === 'inline-grid') return 'grid';
  return null;
}

function mapLayout(
  decls: DeclMap,
  ctx: MapContext,
  res: MapResult,
  changed: ReadonlySet<string>,
): void {
  const t = ctx.type;
  if (t === 'text') return; // vertical align handled by the text planner
  const layout = layoutFromDecls(decls);
  const display = decls.get('display');
  if (t !== 'frame') {
    if (layout) ctx.errors.push(`${ctx.label}: only boards (frames) can have flex/grid layout`);
    const stray = [
      'flex-direction',
      'flex-wrap',
      'align-items',
      'justify-content',
      'align-content',
    ].filter((p) => decls.has(p));
    if (stray.length && !layout)
      ctx.errors.push(`${ctx.label}: ${stray.join(', ')} need display:flex on a board`);
    return;
  }
  if (display !== undefined && !layout && display !== 'block' && display !== 'none') {
    ctx.errors.push(
      `${ctx.label}: display "${display}" has no Penpot equivalent (use flex, grid or nothing)`,
    );
    return;
  }
  const cur = ctx.shape;
  const curLayout = cur
    ? (((cur['layout'] ?? cur['layoutType']) as string | undefined) ?? null)
    : null;
  if (layout === 'grid' && curLayout !== 'grid') {
    ctx.errors.push(
      `${ctx.label}: turning a board into a grid is not supported in patch mode yet; use flex, or create the grid with import`,
    );
    return;
  }
  if (layout !== curLayout) res.attrs['layout'] = layout;
  if (!layout) return;
  // Only the properties that changed, unless the board just got its layout.
  const all = layout !== curLayout || !ctx.shape;
  const touched = (p: string) => all || changed.has(p);
  if (layout === 'flex' && touched('flex-direction')) {
    const dir = decls.get('flex-direction') ?? 'row';
    const reverse = cur ? /reverse/.test(String(cur['layoutFlexDir'] ?? '')) : false;
    if (!/^(row|column|row-reverse|column-reverse)$/.test(dir))
      ctx.errors.push(`${ctx.label}: flex-direction "${dir}"`);
    else {
      const base = dir.replace('-reverse', '');
      if (dir.endsWith('-reverse') && !reverse) {
        ctx.errors.push(
          `${ctx.label}: use flex-direction ${base} and list the children in visual order (no -reverse)`,
        );
      } else res.attrs['layoutFlexDir'] = reverse ? `${base}-reverse` : base;
    }
  }
  if (layout === 'flex' && touched('flex-wrap')) {
    const wrap = decls.get('flex-wrap') ?? 'nowrap';
    res.attrs['layoutWrapType'] = wrap === 'wrap' ? 'wrap' : 'nowrap';
    if (wrap === 'wrap-reverse')
      ctx.errors.push(`${ctx.label}: flex-wrap wrap-reverse has no Penpot equivalent`);
  }
  const ai = decls.get('align-items');
  if (!touched('align-items')) {
    /* unchanged */
  } else if (ai === undefined)
    // CSS: an absent align-items stretches (the editable markup omits it then)
    res.attrs['layoutAlignItems'] = 'stretch';
  else if (ALIGN[ai]) res.attrs['layoutAlignItems'] = ALIGN[ai];
  else ctx.errors.push(`${ctx.label}: align-items "${ai}" has no Penpot equivalent`);
  const jc = decls.get('justify-content');
  if (!touched('justify-content')) {
    /* unchanged */
  } else if (jc === undefined)
    res.attrs['layoutJustifyContent'] = layout === 'flex' ? 'start' : 'stretch';
  else if (JUSTIFY[jc]) res.attrs['layoutJustifyContent'] = JUSTIFY[jc];
  else ctx.errors.push(`${ctx.label}: justify-content "${jc}" has no Penpot equivalent`);
  const ac = decls.get('align-content');
  if (ac !== undefined && touched('align-content')) {
    if (JUSTIFY[ac]) res.attrs['layoutAlignContent'] = JUSTIFY[ac];
    else ctx.errors.push(`${ctx.label}: align-content "${ac}" has no Penpot equivalent`);
  }
  const ji = decls.get('justify-items');
  if (ji !== undefined && touched('justify-items')) {
    if (ALIGN[ji]) res.attrs['layoutJustifyItems'] = ALIGN[ji];
    else ctx.errors.push(`${ctx.label}: justify-items "${ji}" has no Penpot equivalent`);
  }
  // A board becoming a layout needs gap / padding records.
  if (!curLayout) {
    if (!decls.has('gap') && !decls.has('row-gap') && !decls.has('column-gap')) {
      res.attrs['layoutGap'] = { rowGap: 0, columnGap: 0 };
      res.attrs['layoutGapType'] = 'multiple';
    }
    if (![...decls.keys()].some((k) => k.startsWith('padding'))) {
      res.attrs['layoutPadding'] = { p1: 0, p2: 0, p3: 0, p4: 0 };
      res.attrs['layoutPaddingType'] = 'simple';
    }
  }
}

function mapGap(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  if (ctx.type !== 'frame' || !ctx.ownLayout) {
    if ([...decls.keys()].some((k) => k.endsWith('gap')))
      ctx.errors.push(`${ctx.label}: gap needs display:flex or grid on a board`);
    return;
  }
  const cur = (ctx.shape?.['layoutGap'] as Rec | undefined) ?? {};
  let row = (cur['rowGap'] as number | undefined) ?? 0;
  let col = (cur['columnGap'] as number | undefined) ?? 0;
  const gap = decls.get('gap');
  if (gap !== undefined) {
    const parts = splitTopLevel(gap, ' ');
    const a = parsePx(resolveVars(parts[0]!, ctx));
    const b = parsePx(resolveVars(parts[1] ?? parts[0]!, ctx));
    if (parts.length > 2 || a === null || b === null)
      ctx.errors.push(`${ctx.label}: gap "${gap}" must be one or two px/rem lengths`);
    else {
      row = a;
      col = b;
    }
    res.tokens['rowGap'] = slotToken(parts[0]!, ctx, 'gap');
    res.tokens['columnGap'] =
      parts[1] === undefined ? res.tokens['rowGap'] : slotToken(parts[1], ctx, 'gap');
  } else if (!decls.has('row-gap') && !decls.has('column-gap')) {
    row = 0;
    col = 0;
    res.tokens['rowGap'] = null;
    res.tokens['columnGap'] = null;
  }
  for (const [prop, slot] of [
    ['row-gap', 'rowGap'],
    ['column-gap', 'columnGap'],
  ] as const) {
    const v = decls.get(prop);
    if (v === undefined) {
      if (gap === undefined) {
        if (slot === 'rowGap') row = 0;
        else col = 0;
        res.tokens[slot] = null;
      }
      continue;
    }
    const n = parsePx(resolveVars(v, ctx));
    if (n === null) ctx.errors.push(`${ctx.label}: ${prop} "${v}" must be px or rem`);
    else if (slot === 'rowGap') row = n;
    else col = n;
    res.tokens[slot] = slotToken(v, ctx, prop);
  }
  if (row < 0 || col < 0) ctx.errors.push(`${ctx.label}: negative gap`);
  res.attrs['layoutGap'] = { ...cur, rowGap: row, columnGap: col };
}

function mapPadding(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  if (ctx.type !== 'frame' || !ctx.ownLayout) {
    if ([...decls.keys()].some((k) => k.startsWith('padding'))) {
      ctx.errors.push(
        `${ctx.label}: padding needs display:flex or grid on a board (Penpot has no padding elsewhere); position children with left/top instead`,
      );
    }
    return;
  }
  const vals = [0, 0, 0, 0];
  const slots = ['p1', 'p2', 'p3', 'p4'] as const;
  const raw = decls.get('padding');
  if (raw !== undefined) {
    const box = expandBox(raw);
    if (!box) ctx.errors.push(`${ctx.label}: cannot read padding "${raw}"`);
    else
      box.forEach((b, i) => {
        const n = parsePx(resolveVars(b, ctx));
        if (n === null) ctx.errors.push(`${ctx.label}: padding "${b}" must be px or rem`);
        else vals[i] = n;
        res.tokens[slots[i]!] = slotToken(b, ctx, 'padding');
      });
  } else for (const s of slots) res.tokens[s] = null;
  (['padding-top', 'padding-right', 'padding-bottom', 'padding-left'] as const).forEach((p, i) => {
    const v = decls.get(p);
    if (v === undefined) return;
    const n = parsePx(resolveVars(v, ctx));
    if (n === null) ctx.errors.push(`${ctx.label}: ${p} "${v}" must be px or rem`);
    else vals[i] = n;
    res.tokens[slots[i]!] = slotToken(v, ctx, p);
  });
  // Stored as written, next to a border too: Penpot's inner stroke takes no
  // layout space (as the import stores it).
  const cur = (ctx.shape?.['layoutPadding'] as Rec | undefined) ?? {};
  res.attrs['layoutPadding'] = { ...cur, p1: vals[0], p2: vals[1], p3: vals[2], p4: vals[3] };
  res.attrs['layoutPaddingType'] = vals.every((v) => v === vals[0]) ? 'simple' : 'multiple';
}

function parseTracks(v: string, ctx: MapContext): Rec[] | null {
  const out: Rec[] = [];
  const toks = splitTopLevel(v, ' ');
  for (const tk of toks) {
    const rep = /^repeat\(\s*(\d+)\s*,\s*([^)]+)\)$/.exec(tk);
    if (rep) {
      const inner = parseTracks(rep[2]!, ctx);
      if (!inner) return null;
      for (let i = 0; i < +rep[1]!; i++) out.push(...structuredClone(inner));
      continue;
    }
    if (tk === 'auto') out.push({ type: 'auto' });
    else if (/^[\d.]+fr$/.test(tk)) out.push({ type: 'flex', value: parseFloat(tk) });
    else if (/^[\d.]+%$/.test(tk)) out.push({ type: 'percent', value: parseFloat(tk) });
    else if (parsePx(tk) !== null) out.push({ type: 'fixed', value: parsePx(tk) });
    else {
      ctx.errors.push(
        `${ctx.label}: grid track "${tk}" has no Penpot equivalent (px, %, fr, auto)`,
      );
      return null;
    }
  }
  return out;
}

function mapTracks(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  if (ctx.type !== 'frame' || ctx.ownLayout !== 'grid') {
    ctx.errors.push(`${ctx.label}: grid-template-* needs display:grid on a board`);
    return;
  }
  for (const [prop, attr] of [
    ['grid-template-columns', 'layoutGridColumns'],
    ['grid-template-rows', 'layoutGridRows'],
  ] as const) {
    const v = decls.get(prop);
    const tracks = v === undefined ? [] : parseTracks(v, ctx);
    if (!tracks) continue;
    const cur = (ctx.shape?.[attr] as Rec[] | undefined) ?? [];
    // a new count moves the cells (patch.ts, penpot-edit resizeGridTracks)
    if (cur.length && !tracks.length) {
      ctx.errors.push(`${ctx.label}: ${prop} needs at least one track`);
      continue;
    }
    res.attrs[attr] = tracks;
  }
}

// ---------------------------------------------------------------------------
// layout item
// ---------------------------------------------------------------------------

function mapMargin(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  if (!ctx.parentLayout) {
    ctx.errors.push(
      `${ctx.label}: margin has no Penpot equivalent outside a flex/grid parent; position the element with left/top instead`,
    );
    return;
  }
  const vals = [0, 0, 0, 0];
  const slots = ['m1', 'm2', 'm3', 'm4'] as const;
  const raw = decls.get('margin');
  if (raw !== undefined) {
    const box = expandBox(raw);
    if (!box) ctx.errors.push(`${ctx.label}: cannot read margin "${raw}"`);
    else
      box.forEach((b, i) => {
        const n = parsePx(resolveVars(b, ctx));
        if (n === null)
          ctx.errors.push(
            `${ctx.label}: margin "${b}" must be px or rem (auto/% have no Penpot equivalent)`,
          );
        else vals[i] = n;
        res.tokens[slots[i]!] = slotToken(b, ctx, 'margin');
      });
  } else for (const s of slots) res.tokens[s] = null;
  (['margin-top', 'margin-right', 'margin-bottom', 'margin-left'] as const).forEach((p, i) => {
    const v = decls.get(p);
    if (v === undefined) return;
    const n = parsePx(resolveVars(v, ctx));
    if (n === null) ctx.errors.push(`${ctx.label}: ${p} "${v}" must be px or rem`);
    else vals[i] = n;
    res.tokens[slots[i]!] = slotToken(v, ctx, p);
  });
  // A straight path's read-back svg box grew into its margins (converter
  // `pathSvgBox`): the viewport around the line is margin, as on import
  // (`keepSvgBox`), so the written margins are the CSS ones plus that room.
  if (ctx.shape?.['type'] === 'path' && !ctx.shape['layoutItemAbsolute']) {
    const b = pathSvgBox(ctx.shape as never, true);
    if (b.margin)
      [b.top, b.right, b.bottom, b.left].forEach(
        (g, i) => (vals[i] = Math.round((vals[i]! + g) * 1000) / 1000),
      );
  }
  // A negative cross margin on a `fill` item is warned by the planner once
  // the layer's final sizing is known (`negativeMarginNote`).
  const cur = (ctx.shape?.['layoutItemMargin'] as Rec | undefined) ?? {};
  res.attrs['layoutItemMargin'] = { ...cur, m1: vals[0], m2: vals[1], m3: vals[2], m4: vals[3] };
  res.attrs['layoutItemMarginType'] = vals.every((v) => v === vals[0]) ? 'simple' : 'multiple';
}

/**
 * Penpot clamps a `fill` item to a fixed board's content box (WASM flex
 * layout), so a negative cross margin only shifts it, unlike CSS stretch.
 * `layer` holds the layer's final sizing and margin; null when nothing to say.
 */
export function negativeMarginNote(layer: Rec, parentRow: boolean): string | null {
  const m = layer['layoutItemMargin'] as Record<'m1' | 'm2' | 'm3' | 'm4', number> | undefined;
  if (!m) return null;
  const [a, b, key, dim] = parentRow
    ? [m.m1, m.m3, 'layoutItemVSizing', 'height']
    : [m.m4, m.m2, 'layoutItemHSizing', 'width'];
  if (!((a ?? 0) < 0 || (b ?? 0) < 0) || layer[key] !== 'fill') return null;
  return `a negative margin does not widen a fill layer in Penpot (in a fixed-size board it only shifts it); give it a fixed ${dim} to bleed past the padding`;
}

const MIN_MAX = [
  ['min-width', 'layoutItemMinW'],
  ['max-width', 'layoutItemMaxW'],
  ['min-height', 'layoutItemMinH'],
  ['max-height', 'layoutItemMaxH'],
] as const;

function mapMinMax(decls: DeclMap, ctx: MapContext, res: MapResult): void {
  if (!ctx.parentLayout && !ctx.ownLayout) {
    // The box is measured with them (as the browser clamps it); Penpot keeps
    // no min / max outside a layout.
    const set = MIN_MAX.map(([p]) => p).filter((p) => {
      const v = decls.get(p);
      return v !== undefined && v !== 'none' && v !== 'auto';
    });
    if (set.length)
      ctx.warnings.push(
        `${ctx.label}: ${set.join(', ')} not stored (Penpot has min / max sizes only on flex / grid children); the layer keeps the size the browser lays out`,
      );
    return;
  }
  for (const [prop, attr] of MIN_MAX) {
    const v = decls.get(prop);
    // a new layer has none to clear (Penpot refuses a null min / max)
    if (v === undefined || v === 'none' || v === 'auto') {
      if (ctx.shape) {
        res.attrs[attr] = null;
        res.tokens[attr] = null;
      }
      continue;
    }
    const r = resolveVars(v, ctx);
    if (isPercent(r)) {
      // A new layer: `relativeMinMax` resolves it once its box and sizing
      // are known. An existing one: the % replaces its px value, not stored.
      if (!ctx.shape) continue;
      res.attrs[attr] = null;
      res.tokens[attr] = null;
      ctx.warnings.push(
        `${ctx.label}: ${prop}:${v} not stored (Penpot has no relative min / max size); write it in px`,
      );
      continue;
    }
    const n = parsePx(r);
    if (n === null) ctx.errors.push(`${ctx.label}: ${prop} "${v}" must be px or rem`);
    else res.attrs[attr] = n;
    res.tokens[attr] = slotToken(v, ctx, prop);
  }
}

/**
 * Relative min / max sizes of a new layout item, as the import stores them
 * (html-to-penpot `layout-item.ts`): `width: <px>; max-width: 100%` across a
 * flex line or in a grid cell, clamped by its parent, is `fill` capped at the
 * length; another `%` on a `fill` axis is resolved against the parent's
 * content box (noted); on a fixed axis the box already is the clamped size
 * (noted when the `%` holds it). `shape` has its sizing and measured box.
 */
export function relativeMinMax(
  shape: Rec,
  decls: DeclMap,
  opts: {
    grid: boolean;
    row: boolean;
    parentContent: { width: number; height: number } | undefined;
    label: string;
    warnings: string[];
    resolve: (v: string) => string;
  },
): void {
  if (decls.get('position') === 'absolute' || decls.get('position') === 'fixed') return;
  const pct = (v: string | undefined) => {
    const m = v === undefined ? null : /^(-?\d*\.?\d+)%$/.exec(opts.resolve(v).trim());
    return m ? Number(m[1]) / 100 : null;
  };
  for (const axis of ['h', 'v'] as const) {
    const dim = axis === 'h' ? 'width' : 'height';
    const sizingKey = axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing';
    const across = opts.grid || (axis === 'h') !== opts.row;
    const m = shape['layoutItemMargin'] as Record<string, number> | undefined;
    const noMargins = !m || (axis === 'h' ? !m['m2'] && !m['m4'] : !m['m1'] && !m['m3']);
    const len = decls.get(dim) === undefined ? null : parsePx(opts.resolve(decls.get(dim)!));
    const size = shape[dim] as number;
    if (
      across &&
      noMargins &&
      len !== null &&
      pct(decls.get(`max-${dim}`)) === 1 &&
      shape[sizingKey] === 'fix' &&
      size < len - 0.5
    ) {
      shape[sizingKey] = 'fill';
      shape[axis === 'h' ? 'layoutItemMaxW' : 'layoutItemMaxH'] = len;
      continue;
    }
    for (const kind of ['max', 'min'] as const) {
      const prop = `${kind}-${dim}`;
      const p = pct(decls.get(prop));
      if (p === null) continue;
      const key = `layoutItem${kind === 'max' ? 'Max' : 'Min'}${axis === 'h' ? 'W' : 'H'}`;
      const base = opts.parentContent?.[dim];
      const px = base !== undefined ? Math.round(p * base * 100) / 100 : undefined;
      const v = decls.get(prop)!;
      if (shape[sizingKey] === 'fill') {
        if (px === undefined) {
          opts.warnings.push(
            `${opts.label}: ${prop}:${v} not kept (Penpot has no relative min / max size)`,
          );
          continue;
        }
        if (px > 0) shape[key] = px;
        opts.warnings.push(
          `${opts.label}: ${prop}:${v} stored as ${px}px (Penpot has no relative min / max size: it no longer follows the parent's size)`,
        );
      } else if (px !== undefined && Math.abs(size - px) < 0.5) {
        opts.warnings.push(
          `${opts.label}: ${prop}:${v} holds it at ${px}px: stored fixed at that size (Penpot has no relative min / max size)`,
        );
      }
    }
  }
}

function validateGeometry(changed: ReadonlySet<string>, decls: DeclMap, ctx: MapContext): void {
  for (const p of ['width', 'height']) {
    if (!changed.has(p)) continue;
    const v = decls.get(p);
    if (v === undefined) continue;
    const r = resolveVars(v, ctx);
    if (isPercent(r) && !ctx.parentLayout) {
      ctx.errors.push(
        `${ctx.label}: ${p}: ${v} — % sizes only work inside a flex/grid parent (= fill); use px`,
      );
    } else if (
      !isPercent(r) &&
      parsePx(r) === null &&
      !/^(auto|max-content|fit-content|min-content)$/.test(r)
    ) {
      ctx.errors.push(`${ctx.label}: ${p} "${v}" must be px`);
    }
  }
  // Offsets are measured by Chromium (as in the import): px, rem, % and auto.
  const offsetOk = (v: string) => {
    const r = resolveVars(v, ctx).trim();
    return (
      parsePx(r) !== null ||
      isPercent(r) ||
      r === 'auto' ||
      /^calc\((?:[\d.\s+*/()%-]|px|rem)*\)$/i.test(r)
    );
  };
  for (const p of ['left', 'top', 'right', 'bottom']) {
    if (!changed.has(p)) continue;
    const v = decls.get(p);
    if (v !== undefined && !offsetOk(v)) {
      ctx.errors.push(`${ctx.label}: ${p} "${v}" must be px, rem or %`);
    }
  }
  if (changed.has('inset')) {
    const v = decls.get('inset');
    const box = v === undefined ? [] : expandBox(v);
    if (!box || !box.every(offsetOk))
      ctx.errors.push(`${ctx.label}: inset "${v}" must be 1-4 px, rem or % offsets`);
  }
  if (changed.has('transform')) {
    const v = decls.get('transform') ?? '';
    const rest = v.replace(/translate\([^)]*\)|rotate\([^)]*\)|matrix\([^)]*\)/g, '').trim();
    if (rest && rest !== 'none')
      ctx.errors.push(
        `${ctx.label}: transform "${rest}" has no Penpot equivalent (translate/rotate only)`,
      );
  }
}

/** Sizing implied by CSS for an axis, when `data-sizing` does not say. */
/**
 * The fixed `flex-basis` a style sets (the longhand, else the `flex`
 * shorthand's basis): a length (`260px`, `10rem`, `calc(…)`), not `auto`,
 * `content`, a content keyword or a `%`. In a flex parent it sizes the main
 * axis, so the import stores that axis `fix` (html-to-penpot
 * `layoutItemFromComputed`); undefined otherwise. `flex: 260px` alone grows
 * (`1 1 260px`): the caller checks the grow first.
 */
export function fixedFlexBasis(decls: DeclMap): string | undefined {
  let basis = decls.get('flex-basis');
  if (basis === undefined) {
    const flex = decls.get('flex');
    if (flex === undefined) return undefined;
    basis = splitTopLevel(flex.trim(), ' ').find(
      (t) => !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t),
    );
    if (basis === undefined) return undefined;
  }
  const t = basis.trim();
  if (
    /^(auto|content|initial|inherit|unset|revert|none|min-content|max-content|fit-content.*)$/.test(
      t,
    ) ||
    t.includes('%')
  )
    return undefined;
  return /\d/.test(t) ? t : undefined;
}

/** A style's flex-grow (the longhand, else the `flex` shorthand's; `auto` = 1, `none` = 0). */
export function flexGrowOf(decls: DeclMap): number {
  const grow = decls.get('flex-grow');
  if (grow !== undefined) return parseFloat(grow) || 0;
  const flex = decls.get('flex')?.trim();
  if (flex === undefined) return 0;
  if (flex === 'auto') return 1;
  return parseFloat(splitTopLevel(flex, ' ')[0]!) || 0;
}

export function inferSizing(
  decls: DeclMap,
  axis: 'h' | 'v',
  parentLayout: 'flex' | 'grid' | null,
  parentRow: boolean,
  /** The parent's CSS `align-items` (absent = CSS default, `stretch`). */
  parentAlignItems?: string,
  item: {
    /** The layer's type: only boards (and texts) hug; a rect, image, path… has no content. */
    type?: string;
    /** A grid parent's CSS `justify-items` (absent = CSS default, `stretch`). */
    parentJustifyItems?: string;
  } = {},
): 'fix' | 'fill' | 'auto' {
  const s = inferSizingOf(decls, axis, parentLayout, parentRow, parentAlignItems, item);
  // Nothing to hug (`auto` on a rect keeps its first size, which the layout
  // then takes as its minimum): the size it is given, as the import does.
  return s === 'auto' && item.type !== undefined && !HUGS.has(item.type) ? 'fix' : s;
}

/** Layer types whose `auto` sizing hugs something. */
const HUGS = new Set(['frame', 'text', 'group', 'bool']);

function inferSizingOf(
  decls: DeclMap,
  axis: 'h' | 'v',
  parentLayout: 'flex' | 'grid' | null,
  parentRow: boolean,
  parentAlignItems: string | undefined,
  item: { type?: string; parentJustifyItems?: string },
): 'fix' | 'fill' | 'auto' {
  const dim = decls.get(axis === 'h' ? 'width' : 'height');
  const main = parentLayout === 'flex' && (axis === 'h') === parentRow;
  if (main) {
    const flex = decls.get('flex');
    const grow = decls.get('flex-grow');
    const g =
      grow !== undefined
        ? parseFloat(grow)
        : flex !== undefined
          ? parseFloat(splitTopLevel(flex, ' ')[0]!)
          : 0;
    if (g > 0) return 'fill';
  }
  // `align-self: stretch` on the cross axis of a flex parent fills it (the
  // dialect's fill, as the import reads a stretched child)
  // A flex child with no cross size stretches when its own `align-self` (or,
  // without one, the parent's `align-items`, CSS default `stretch`) says so.
  const cross = parentLayout === 'flex' && (axis === 'h') !== parentRow;
  const self = decls.get('align-self');
  const stretches =
    self === 'stretch' ||
    ((self === undefined || self === 'auto') && (parentAlignItems ?? 'stretch') === 'stretch');
  if (cross && (dim === undefined || dim === 'auto') && stretches) return 'fill';
  // A grid item without a size stretches over its cell (`justify-items` /
  // `align-items` `normal` / `stretch`, the CSS default), as the import reads it.
  if (parentLayout === 'grid' && (dim === undefined || dim === 'auto')) {
    const own = decls.get(axis === 'h' ? 'justify-self' : 'align-self');
    const align =
      own !== undefined && own !== 'auto'
        ? own
        : ((axis === 'h' ? item.parentJustifyItems : parentAlignItems) ?? 'stretch');
    if (align === 'stretch' || align === 'normal' || align === 'legacy') return 'fill';
  }
  if (dim === undefined) return parentLayout ? 'auto' : 'fix';
  if (isPercent(dim) || dim === 'stretch') return 'fill';
  if (/^(auto|max-content|fit-content|min-content)$/.test(dim)) return 'auto';
  return 'fix';
}
