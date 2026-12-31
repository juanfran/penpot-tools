/**
 * Neutral text model → Penpot text `content` tree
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
import type { Fill, HexColor } from '@penpot-tools/converter/types';
import { penpotFontCatalog } from './fonts/catalog.ts';
import { resolveFont } from './fonts/resolve.ts';
import type { FontCatalog } from './fonts/types.ts';
import type {
  PenpotParagraph,
  PenpotTextAttrs,
  PenpotTextContent,
  PenpotTextLeaf,
  TextFill,
  TextLeafModel,
  TextModel,
  TextParagraphModel,
  TextStyle,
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

export interface BuildTextOptions {
  catalog?: FontCatalog;
  /** Generates the editor-style `key` of each node. Default: random base36. */
  key?: () => string;
}

export interface BuiltTextContent {
  content: PenpotTextContent;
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

// Shortest exact representation.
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
  }
  return out;
}

function textAttrs(style: TextStyle, catalog: FontCatalog, warnings: string[]): PenpotTextAttrs {
  const font = resolveFont(
    {
      family: style.fontFamily ?? PENPOT_TEXT_DEFAULTS.fontId,
      weight: style.fontWeight,
      style: style.fontStyle,
    },
    catalog,
  );
  if (font.warning) warnings.push(font.warning);

  const size = clampNum(style.fontSize, FONT_SIZE_RANGE, 'font-size', warnings);
  const spacing = clampNum(style.letterSpacing, SPACING_RANGE, 'letter-spacing', warnings);
  return {
    fontId: font.fontId,
    fontFamily: font.fontFamily,
    fontVariantId: font.fontVariantId,
    fontWeight: font.fontWeight,
    fontStyle: font.fontStyle,
    fontSize: size === undefined ? PENPOT_TEXT_DEFAULTS.fontSize : num(size),
    letterSpacing: spacing === undefined ? PENPOT_TEXT_DEFAULTS.letterSpacing : num(spacing),
    textDecoration: style.textDecoration ?? PENPOT_TEXT_DEFAULTS.textDecoration,
    textTransform: style.textTransform ?? PENPOT_TEXT_DEFAULTS.textTransform,
    fills: fillsOf(style, warnings),
  };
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
    return {
      type: 'paragraph',
      key: key(),
      textAlign: p.align ?? 'left',
      textDirection: p.direction === 'rtl' ? 'rtl' : 'ltr',
      ...(p.bullet ? { listStyleType: 'disc' as const } : {}),
      lineHeight: lineHeight === undefined ? PENPOT_TEXT_DEFAULTS.lineHeight : num(lineHeight),
      ...textAttrs(first, catalog, []),
      children: leaves,
    };
  }) as [PenpotParagraph, ...PenpotParagraph[]];
  for (const w of leafWarnings) warnOnce(w);

  return {
    content: {
      type: 'root',
      key: key(),
      verticalAlign: model.verticalAlign ?? 'top',
      children: [{ type: 'paragraph-set', children: paragraphs }],
    },
    warnings,
  };
}

interface AnyTextNode {
  text?: unknown;
  children?: AnyTextNode[];
}

/** Plain text of a content tree, paragraphs joined with `\n` (like Penpot's `content->text`). */
export function contentToText(
  content: PenpotTextContent | { children?: unknown } | null | undefined,
): string {
  return (((content ?? {}) as AnyTextNode).children ?? [])
    .flatMap((set) => set.children ?? [])
    .map((p) => (p.children ?? []).map((l) => (typeof l.text === 'string' ? l.text : '')).join(''))
    .join('\n');
}
