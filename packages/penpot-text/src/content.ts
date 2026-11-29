/**
 * Neutral text model ⇄ Penpot text `content` tree
 * (`root → paragraph-set → paragraph → leaf`).
 *
 * The attribute set matches what Penpot's text editor v2 writes
 * (frontend/src/app/util/text/content/from_dom.cljs):
 *
 * - root: `type`, `key`, `verticalAlign`, `children: [paragraph-set]`.
 * - paragraph: `type`, `key`, `textAlign`, `textDirection`, `lineHeight` and the
 *   full font/fill set (it mirrors the first leaf; only `lineHeight`,
 *   `textAlign` and `textDirection` affect layout).
 * - leaf: `text`, `key`, `fontId`, `fontFamily`, `fontVariantId`, `fontSize`,
 *   `fontWeight`, `fontStyle`, `letterSpacing`, `textDecoration`,
 *   `textTransform`, `fills`, and `typographyRefId`/`typographyRefFile` only
 *   when a library typography is applied. No `lineHeight` on leaves: it is a
 *   paragraph attribute in Penpot.
 *
 * All numeric attributes are strings (`"14"`, `"1.2"`, `"0"`), colors lowercase
 * `#rrggbb`.
 */
import type { Fill, HexColor, Uuid } from '@penpot-tools/converter/types';
import { penpotFontCatalog } from './fonts/catalog.ts';
import { resolveFont } from './fonts/resolve.ts';
import type { FontCatalog } from './fonts/types.ts';
import type {
  PenpotParagraph,
  PenpotTextAttrs,
  PenpotTextContent,
  PenpotTextLeaf,
  TextAlign,
  TextDirection,
  TextFill,
  TextLeafModel,
  TextModel,
  TextParagraphModel,
  TextStyle,
  TextTokenRefs,
  VerticalAlign,
} from './model.ts';

/** Penpot's `default-text-attrs`. */
export const PENPOT_TEXT_DEFAULTS = {
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: '14',
  fontWeight: '400',
  fontStyle: 'normal',
  lineHeight: '1.2',
  letterSpacing: '0',
  textTransform: 'none',
  textAlign: 'left',
  textDecoration: 'none',
  textDirection: 'ltr',
  verticalAlign: 'top',
  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
} as const;

// Validation ranges from common/src/app/common/types/text.cljc.
const FONT_SIZE_RANGE = [3, 1000] as const;
const SPACING_RANGE = [-200, 200] as const;

/** Shape-level `appliedTokens` keys for text attributes. */
const TOKEN_ATTR: Record<keyof TextTokenRefs, string> = {
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  fontWeight: 'fontWeight',
  lineHeight: 'lineHeight',
  letterSpacing: 'letterSpacing',
  textDecoration: 'textDecoration',
  textTransform: 'textCase',
  typography: 'typography',
  fill: 'fill',
};

export interface BuildTextOptions {
  catalog?: FontCatalog;
  /** Generates the editor-style `key` of each node. Default: random base36. */
  key?: () => string;
}

export interface BuiltTextContent {
  content: PenpotTextContent;
  /** Shape-level `appliedTokens` entries for `model.tokens` (merge into the shape's map). */
  appliedTokens: Record<string, string>;
  warnings: string[];
}

const randomKey = () => Math.random().toString(36).slice(2, 13);

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(255, n)))
    .toString(16)
    .padStart(2, '0');

/** Parse `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()/rgba()` into lowercase hex + alpha. */
export function parseCssColor(input: string): { hex: string; alpha: number } | null {
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) {
    const [r, g, b, a] = m[1]!.split('').map((c) => parseInt(c + c, 16));
    return { hex: `#${hex2(r!)}${hex2(g!)}${hex2(b!)}`, alpha: a === undefined ? 1 : a / 255 };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return { hex: `#${m[1]}`, alpha: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const a =
      m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { hex: `#${hex2(+m[1]!)}${hex2(+m[2]!)}${hex2(+m[3]!)}`, alpha: a };
  }
  return null;
}

const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

function toPenpotFill(fill: TextFill, warnings: string[]): Fill | null {
  const out: Fill = {};
  let opacity = fill.opacity ?? 1;
  if (fill.gradient) {
    out.fillColorGradient = fill.gradient;
  } else if (fill.color !== undefined) {
    const c = parseCssColor(fill.color);
    if (!c) {
      warnings.push(`unsupported text color "${fill.color}"; using #000000`);
      out.fillColor = '#000000' as HexColor;
    } else {
      out.fillColor = c.hex as HexColor;
      opacity *= c.alpha;
    }
  } else {
    return null;
  }
  out.fillOpacity = round(Math.max(0, Math.min(1, opacity)));
  if (fill.refId) out.fillColorRefId = fill.refId as Uuid;
  if (fill.refFile) out.fillColorRefFile = fill.refFile as Uuid;
  return out;
}

function fillsOf(style: TextStyle, warnings: string[]): Fill[] {
  const src = style.fills ?? (style.color !== undefined ? [{ color: style.color }] : undefined);
  if (!src)
    return PENPOT_TEXT_DEFAULTS.fills.map((f) => ({ ...f, fillColor: f.fillColor as HexColor }));
  return src.map((f) => toPenpotFill(f, warnings)).filter((f): f is Fill => f !== null);
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

// Shortest exact representation, so values read from a file round-trip unchanged.
const num = (n: number) => String(n);

function clampNum(
  value: number | undefined,
  [min, max]: readonly [number, number],
  what: string,
  warnings: string[],
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value)) {
    warnings.push(`invalid ${what} ${value}; ignored`);
    return undefined;
  }
  if (value < min || value > max) {
    const c = Math.max(min, Math.min(max, value));
    warnings.push(`${what} ${value} is outside Penpot's range [${min}, ${max}]; clamped to ${c}`);
    return c;
  }
  return value;
}

/** Merge styles left to right; `undefined` keys never override. */
function cascade(...styles: (TextStyle | undefined)[]): TextStyle {
  const out: TextStyle = {};
  for (const s of styles) {
    if (!s) continue;
    for (const [k, v] of Object.entries(s)) {
      if (v !== undefined) (out as Record<string, unknown>)[k] = v;
    }
    // A `color` shorthand later in the cascade replaces inherited `fills`.
    if (s.color !== undefined && s.fills === undefined) delete out.fills;
    // An explicit family without explicit ids drops inherited ids.
    if (s.fontFamily !== undefined && s.fontId === undefined) {
      delete out.fontId;
      delete out.fontVariantId;
    }
  }
  return out;
}

function textAttrs(style: TextStyle, catalog: FontCatalog, warnings: string[]): PenpotTextAttrs {
  let font: Pick<
    PenpotTextAttrs,
    'fontId' | 'fontFamily' | 'fontVariantId' | 'fontWeight' | 'fontStyle'
  >;
  if (style.fontId) {
    const entry = catalog.byId.get(style.fontId);
    const variant = entry?.variants.find((v) => v.id === style.fontVariantId) ?? undefined;
    font = {
      fontId: style.fontId,
      fontFamily: style.fontFamily ?? entry?.family ?? style.fontId,
      fontVariantId: style.fontVariantId ?? variant?.id ?? 'regular',
      fontWeight: String(style.fontWeight ?? variant?.weight ?? '400'),
      fontStyle: style.fontStyle ?? variant?.style ?? 'normal',
    };
    if (!entry)
      warnings.push(`font id "${style.fontId}" is not in the font catalog; written as-is`);
  } else {
    const r = resolveFont(
      {
        family: style.fontFamily ?? PENPOT_TEXT_DEFAULTS.fontId,
        weight: style.fontWeight,
        style: style.fontStyle,
      },
      catalog,
    );
    if (r.warning) warnings.push(r.warning);
    font = {
      fontId: r.fontId,
      fontFamily: r.fontFamily,
      fontVariantId: r.fontVariantId,
      fontWeight: r.fontWeight,
      fontStyle: r.fontStyle,
    };
  }

  const size = clampNum(style.fontSize, FONT_SIZE_RANGE, 'font-size', warnings);
  const spacing = clampNum(style.letterSpacing, SPACING_RANGE, 'letter-spacing', warnings);
  const attrs: PenpotTextAttrs = {
    ...font,
    fontSize: size === undefined ? PENPOT_TEXT_DEFAULTS.fontSize : num(size),
    letterSpacing: spacing === undefined ? PENPOT_TEXT_DEFAULTS.letterSpacing : num(spacing),
    textDecoration: style.textDecoration ?? PENPOT_TEXT_DEFAULTS.textDecoration,
    textTransform: style.textTransform ?? PENPOT_TEXT_DEFAULTS.textTransform,
    fills: fillsOf(style, warnings),
  };
  if (style.typography) {
    attrs.typographyRefId = style.typography.id as Uuid;
    attrs.typographyRefFile = style.typography.fileId as Uuid;
  }
  return attrs;
}

/**
 * Normalise paragraphs: split leaves at `\n` into new paragraphs (each new
 * paragraph keeps the paragraph settings), drop empty leaves inside
 * non-empty paragraphs, and give empty paragraphs one empty leaf.
 */
export function normalizeParagraphs(
  paragraphs: readonly TextParagraphModel[],
): TextParagraphModel[] {
  const out: TextParagraphModel[] = [];
  for (const p of paragraphs.length ? paragraphs : [{ leaves: [] }]) {
    const { leaves, ...settings } = p;
    let current: TextLeafModel[] = [];
    const flush = () => {
      const nonEmpty = current.filter((l) => l.text !== '');
      out.push({
        ...settings,
        leaves: nonEmpty.length
          ? nonEmpty
          : [{ text: '', ...(current[0]?.style ? { style: current[0].style } : {}) }],
      });
      current = [];
    };
    for (const leaf of leaves) {
      const lines = leaf.text.replace(/\r\n?/g, '\n').split('\n');
      lines.forEach((line, i) => {
        if (i > 0) flush();
        current.push({ ...leaf, text: line });
      });
    }
    flush();
  }
  return out;
}

/** Convenience: plain text (with `\n` paragraph breaks) in one style. */
export function plainTextModel(
  text: string,
  style?: TextStyle,
  opts: Omit<TextModel, 'paragraphs' | 'style'> & { align?: TextAlign } = {},
): TextModel {
  const { align, ...rest } = opts;
  return {
    ...rest,
    ...(style ? { style } : {}),
    paragraphs: [{ ...(align ? { align } : {}), leaves: [{ text }] }],
  };
}

const ALIGNS = new Set(['left', 'center', 'right', 'justify']);
const VALIGNS = new Set(['top', 'center', 'bottom']);

/** Build the Penpot `content` tree for a text shape from the neutral model. */
export function buildTextContent(model: TextModel, opts: BuildTextOptions = {}): BuiltTextContent {
  const catalog = opts.catalog ?? penpotFontCatalog();
  const key = opts.key ?? randomKey;
  const warnings: string[] = [];
  const warnOnce = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const leafWarnings: string[] = [];

  const paragraphs = normalizeParagraphs(model.paragraphs).map((p): PenpotParagraph => {
    const paraStyle = cascade(model.style, p.style);
    const leaves = p.leaves.map((leaf): PenpotTextLeaf => {
      const style = cascade(paraStyle, leaf.style);
      if (leaf.style?.lineHeight !== undefined && leaf.style.lineHeight !== paraStyle.lineHeight) {
        warnOnce(
          'line-height is a paragraph attribute in Penpot; per-span line-height is ignored (set it on the paragraph)',
        );
      }
      return { text: leaf.text, key: key(), ...textAttrs(style, catalog, leafWarnings) };
    }) as [PenpotTextLeaf, ...PenpotTextLeaf[]];

    // The paragraph mirrors its first leaf (what the editor does when you type),
    // except for the paragraph-level attributes.
    const first = cascade(paraStyle, p.leaves[0]?.style);
    const lineHeight = clampNum(
      paraStyle.lineHeight ?? p.leaves[0]?.style?.lineHeight,
      SPACING_RANGE,
      'line-height',
      warnings,
    );
    let align = p.align ?? 'left';
    if (!ALIGNS.has(align)) {
      warnOnce(`unsupported text-align "${align}"; using left`);
      align = 'left';
    }
    return {
      type: 'paragraph',
      key: key(),
      textAlign: align,
      textDirection: p.direction === 'rtl' ? 'rtl' : 'ltr',
      lineHeight: lineHeight === undefined ? PENPOT_TEXT_DEFAULTS.lineHeight : num(lineHeight),
      ...textAttrs(first, catalog, []),
      children: leaves,
    };
  }) as [PenpotParagraph, ...PenpotParagraph[]];
  for (const w of leafWarnings) warnOnce(w);

  let verticalAlign: VerticalAlign = model.verticalAlign ?? 'top';
  if (!VALIGNS.has(verticalAlign)) {
    warnOnce(`unsupported vertical-align "${verticalAlign}"; using top`);
    verticalAlign = 'top';
  }

  const appliedTokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(model.tokens ?? {})) {
    const attr = TOKEN_ATTR[k as keyof TextTokenRefs];
    if (attr && v) appliedTokens[attr] = v;
  }

  return {
    content: {
      type: 'root',
      key: key(),
      verticalAlign,
      children: [{ type: 'paragraph-set', children: paragraphs }],
    },
    appliedTokens,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

interface AnyTextNode {
  type?: string;
  text?: string;
  children?: AnyTextNode[];
  [k: string]: unknown;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
const numOf = (v: unknown): number | undefined => {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : undefined;
};
const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '');

function readFills(node: AnyTextNode): TextFill[] | undefined {
  // Legacy content stored a single fill flat on the node.
  const raw = Array.isArray(node['fills'])
    ? (node['fills'] as Record<string, unknown>[])
    : node['fillColor'] !== undefined || node['fillColorGradient'] !== undefined
      ? [node as Record<string, unknown>]
      : undefined;
  if (!raw) return undefined;
  return raw.map((f) => {
    const out: TextFill = {};
    if (typeof f['fillColor'] === 'string') out.color = f['fillColor'].toLowerCase();
    if (f['fillColorGradient'])
      out.gradient = f['fillColorGradient'] as TextFill['gradient'] & object;
    if (typeof f['fillOpacity'] === 'number') out.opacity = f['fillOpacity'];
    if (typeof f['fillColorRefId'] === 'string') out.refId = f['fillColorRefId'];
    if (typeof f['fillColorRefFile'] === 'string') out.refFile = f['fillColorRefFile'];
    return out;
  });
}

function readStyle(node: AnyTextNode, withLineHeight: boolean): TextStyle {
  const s: TextStyle = {};
  const fontId = str(node['fontId']);
  const family = str(node['fontFamily']);
  if (fontId) s.fontId = fontId;
  if (family) s.fontFamily = unquote(family);
  const variant = str(node['fontVariantId']);
  if (variant) s.fontVariantId = variant;
  const weight = str(node['fontWeight']);
  if (weight) s.fontWeight = /^\d+$/.test(weight) ? Number(weight) : weight;
  const style = str(node['fontStyle']);
  if (style) s.fontStyle = style === 'italic' ? 'italic' : 'normal';
  const size = numOf(node['fontSize']);
  if (size !== undefined) s.fontSize = size;
  if (withLineHeight) {
    const lh = numOf(node['lineHeight']);
    if (lh !== undefined) s.lineHeight = lh;
  }
  const ls = numOf(node['letterSpacing']);
  if (ls !== undefined) s.letterSpacing = ls;
  const deco = str(node['textDecoration']);
  if (deco === 'underline' || deco === 'line-through' || deco === 'none') s.textDecoration = deco;
  const tt = str(node['textTransform']);
  if (tt === 'uppercase' || tt === 'lowercase' || tt === 'capitalize' || tt === 'none') {
    s.textTransform = tt;
  }
  const fills = readFills(node);
  if (fills) s.fills = fills;
  const tid = str(node['typographyRefId']);
  const tfile = str(node['typographyRefFile']);
  if (tid && tfile) s.typography = { id: tid, fileId: tfile };
  return s;
}

/**
 * Read a Penpot text `content` tree back into the neutral model. Every leaf
 * carries its full explicit style (including `fontId`/`fontVariantId`), so
 * `buildTextContent(readTextContent(c))` reproduces `c` attribute for
 * attribute (keys aside).
 */
export function readTextContent(
  content: PenpotTextContent | { children?: unknown } | null | undefined,
): TextModel {
  const root = (content ?? {}) as AnyTextNode;
  const paragraphs: TextParagraphModel[] = [];
  for (const set of root.children ?? []) {
    for (const p of set.children ?? []) {
      const align = str(p['textAlign']);
      const direction = str(p['textDirection']) ?? str(p['direction']);
      const paraStyle = readStyle(p, true);
      const leaves = (p.children ?? []).map((leaf): TextLeafModel => {
        const style = readStyle(leaf, false);
        return { text: typeof leaf.text === 'string' ? leaf.text : '', style };
      });
      const lineHeight =
        paraStyle.lineHeight ?? numOf((p.children ?? [])[0]?.['lineHeight']) ?? undefined;
      paragraphs.push({
        ...(align && ALIGNS.has(align) ? { align: align as TextAlign } : {}),
        ...(direction === 'rtl' || direction === 'ltr'
          ? { direction: direction as TextDirection }
          : {}),
        ...(lineHeight !== undefined ? { style: { lineHeight } } : {}),
        leaves: leaves.length ? leaves : [{ text: '' }],
      });
    }
  }
  const va = str(root['verticalAlign']);
  return {
    paragraphs,
    ...(va && VALIGNS.has(va) ? { verticalAlign: va as VerticalAlign } : {}),
  };
}

/** Plain text of a content tree, paragraphs joined with `\n` (like Penpot's `content->text`). */
export function contentToText(
  content: PenpotTextContent | { children?: unknown } | null | undefined,
): string {
  return readTextContent(content)
    .paragraphs.map((p) => p.leaves.map((l) => l.text).join(''))
    .join('\n');
}
