import {
  buildTextContent,
  normalizeParagraphs,
  resolveFont,
  splitFamilyList,
  type FontCatalog,
  type GrowType,
  type PenpotTextContent,
  type TextAlign,
  type TextFill,
  type TextLeafModel,
  type TextModel,
  type TextStyle,
  type VerticalAlign,
} from '@penpot-tools/penpot-text';
import type {
  MeasuredNode,
  MeasuredRect,
  PickedComputedStyle,
  TextRun,
  TextRunStyle,
} from '../types';
import { parseColor, parsePx } from './css';
import { isFixedLength } from '../layout/layout-item';
import { gradientFillFromBackgroundImage, splitTopLevel } from '../visual/gradients';

/** The family stack of the measurement preflight: text the author left unstyled. */
const PREFLIGHT_FAMILY_HEAD = 'ui-sans-serif';
/** Penpot's default font, used for text without an authored family. */
export const DEFAULT_FAMILY = 'sourcesanspro';

export interface BuiltText {
  content: PenpotTextContent;
  growType: GrowType;
  /** Text box in walker coordinates: the element's content box. */
  box: MeasuredRect;
  /** The element's padding around `box` (a text shape has none). */
  padding: { top: number; right: number; bottom: number; left: number };
  /** Paragraphs that did not wrap in Chromium (used to keep single lines single). */
  wrapped: boolean;
  warnings: string[];
  /**
   * Families the text asked for that Penpot lacks, and the font it uses
   * instead: reported once per import (`tree.ts`), not per text.
   */
  substitutions: Array<{ requested: string; used: string }>;
}

function px(v: string | undefined): number {
  return parsePx(v ?? '') ?? 0;
}

function familyOf(cssFamily: string): string {
  const first =
    cssFamily
      .split(',')[0]
      ?.trim()
      .replace(/^["']|["']$/g, '') ?? '';
  if (!first || first === PREFLIGHT_FAMILY_HEAD) return DEFAULT_FAMILY;
  return cssFamily;
}

function weightOf(w: string): number {
  const n = Number(w);
  if (Number.isFinite(n)) return n;
  return w === 'bold' ? 700 : 400;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * CSS `line-height` (computed: `normal` or px) → Penpot unitless multiplier.
 * `normal` has no number of its own: without the line box Chromium used
 * ({@link paragraphLineHeights}) it falls back to Penpot's default, 1.2.
 */
export function lineHeightRatio(
  style: Pick<PickedComputedStyle, 'lineHeight' | 'fontSize'>,
): number {
  const size = px(style.fontSize) || 14;
  const lh = style.lineHeight;
  if (!lh || lh === 'normal') return 1.2;
  const p = parsePx(lh);
  if (p !== null) return round3(p / size);
  const n = Number(lh);
  return Number.isFinite(n) ? n : 1.2;
}

/**
 * Penpot `lineHeight` of each paragraph of a `line-height: normal` text, from
 * the line box height Chromium used (`usedPx`, one per paragraph, measured by
 * the walker with the paragraph's block font as strut and every run's font).
 *
 * Penpot gives each line `lineHeight × size` of its largest run (Skia's
 * height override, per run), so the ratio is the used height over the
 * paragraph's largest font size, rounded like the px path (3 decimals).
 * Mixed sizes therefore keep Chromium's line height for lines that hold the
 * largest run; a wrapped line holding only smaller runs gets proportionally
 * less (Chromium keeps the strut there). A paragraph whose runs are all
 * smaller than its block font keeps the strut's height (ratio > normal).
 */
export function paragraphLineHeights(
  paragraphs: readonly { leaves: readonly TextLeafModel[] }[],
  usedPx: readonly number[],
): number[] {
  return paragraphs.map((p, i) => {
    const used = usedPx[Math.min(i, usedPx.length - 1)]!;
    const sizes = p.leaves.map((l) => l.style?.fontSize ?? 14);
    const size = Math.max(...sizes, 0) || 14;
    return round3(used / size);
  });
}

function decorationOf(deco: string, warn: (w: string) => void): TextStyle['textDecoration'] {
  const parts = new Set(deco.split(/\s+/).filter((d) => d && d !== 'none'));
  if (parts.has('overline')) warn('text-decoration: overline is not supported by Penpot');
  if (parts.has('underline') && parts.has('line-through')) {
    warn('underline + line-through on the same text: Penpot keeps only underline');
  }
  if (parts.has('underline')) return 'underline';
  if (parts.has('line-through')) return 'line-through';
  return 'none';
}

function transformOf(tt: string, warn: (w: string) => void): TextStyle['textTransform'] {
  if (tt === 'uppercase' || tt === 'lowercase' || tt === 'capitalize' || tt === 'none') return tt;
  if (tt) warn(`text-transform "${tt}" is not supported by Penpot`);
  return 'none';
}

function runStyleOf(cs: PickedComputedStyle): TextRunStyle {
  return {
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    fontStyle: cs.fontStyle,
    color: cs.color,
    letterSpacing: cs.letterSpacing,
    textTransform: cs.textTransform,
    textDecoration: cs.textDecorationLine ?? 'none',
  };
}

function fillsOf(color: string, gradientFills: TextFill[] | null): TextFill[] {
  if (gradientFills) return gradientFills;
  const c = parseColor(color);
  if (!c) return [{ color: '#000000', opacity: 0 }];
  return [{ color: c.hex.toLowerCase(), opacity: c.opacity }];
}

function leafStyle(
  run: TextRunStyle,
  gradientFills: TextFill[] | null,
  warn: (w: string) => void,
): TextStyle {
  const ls = run.letterSpacing === 'normal' ? 0 : px(run.letterSpacing);
  const style: TextStyle = {
    fontFamily: familyOf(run.fontFamily),
    fontWeight: weightOf(run.fontWeight),
    fontStyle:
      run.fontStyle === 'italic' || run.fontStyle.startsWith('oblique') ? 'italic' : 'normal',
    fontSize: px(run.fontSize) || 14,
    letterSpacing: Math.round(ls * 100) / 100,
    textDecoration: decorationOf(run.textDecoration, warn),
    textTransform: transformOf(run.textTransform, warn),
    fills: fillsOf(run.color, gradientFills),
  };
  if (run.inlineBackground) {
    warn(
      `a background on an inline span (${run.inlineBackground}) is not supported inside a Penpot text; dropped`,
    );
  }
  if (run.inlineVerticalAlign && run.inlineVerticalAlign !== 'baseline') {
    warn(
      `vertical-align "${run.inlineVerticalAlign}" on an inline span is not supported; drawn on the baseline`,
    );
  }
  return style;
}

function sameStyle(a: TextStyle, b: TextStyle): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function alignOf(cs: PickedComputedStyle, centering: { textAlign?: string }): TextAlign {
  const a = centering.textAlign ?? cs.textAlign;
  const rtl = cs.direction === 'rtl';
  switch (a) {
    case 'center':
    case '-webkit-center':
      return 'center';
    case 'right':
    case '-webkit-right':
      return 'right';
    case 'justify':
      return 'justify';
    case 'end':
      return rtl ? 'left' : 'right';
    case 'start':
      return rtl ? 'right' : 'left';
    default:
      return 'left';
  }
}

/**
 * A text element that is itself a flex container (`display:flex;
 * align-items:center`) aligns its text box: the vertical axis becomes
 * Penpot's `verticalAlign`, the horizontal one `textAlign`.
 */
export function flexTextAlignment(cs: PickedComputedStyle): {
  textAlign?: string;
  verticalAlign?: VerticalAlign;
} {
  if (cs.display !== 'flex' && cs.display !== 'inline-flex') return {};
  const column = cs.flexDirection === 'column' || cs.flexDirection === 'column-reverse';
  const horizontal = column ? cs.alignItems : cs.justifyContent;
  const vertical = column ? cs.justifyContent : cs.alignItems;
  const out: { textAlign?: string; verticalAlign?: VerticalAlign } = {};
  if (horizontal === 'center') out.textAlign = 'center';
  else if (horizontal === 'flex-end' || horizontal === 'end' || horizontal === 'right')
    out.textAlign = 'right';
  if (vertical === 'center') out.verticalAlign = 'center';
  else if (vertical === 'flex-end' || vertical === 'end') out.verticalAlign = 'bottom';
  return out;
}

/** An authored width (px or %) its single line fits in, with room to spare. */
export function fitsAuthoredWidth(node: MeasuredNode, box: MeasuredRect): boolean {
  const w = node.authored?.['width'];
  if (!w || !/\d/.test(w) || /^(auto|none|fit-content|max-content|min-content)/.test(w.trim()))
    return false;
  return node.textWidth !== undefined && box.width - node.textWidth > 2;
}

/**
 * Grow type, from what the author wrote and how Chromium laid the text out:
 *
 * 1. `data-grow-type="auto-width|auto-height|fixed"` wins.
 * 2. `fixed` when the box is taller than its lines (an explicit height,
 *    a stretched flex item, vertical centring), or when it has an authored
 *    width + height and clips (`overflow` not visible / `text-overflow`).
 * 3. `auto-width` for `white-space: nowrap|pre`, unless the line fits an
 *    authored width with room to spare (then rule 6).
 * 4. `auto-height` when the text wrapped (more line boxes than paragraphs).
 * 5. `auto-width` when the box hugs its text (no width of its own).
 * 6. `auto-height` otherwise: the box is wider than its single line (an
 *    authored width or a stretched block), so the width is kept.
 */
export function inferGrowType(
  node: MeasuredNode,
  box: MeasuredRect,
  paragraphs: number,
  lineHeightPx: number,
  verticalAlign: VerticalAlign,
): GrowType {
  const explicit = node.dataAttrs['data-grow-type'] ?? node.pinnedGrowType;
  if (explicit === 'auto-width' || explicit === 'auto-height' || explicit === 'fixed')
    return explicit;
  const cs = node.computedStyle;
  const lines = node.textLines ?? paragraphs;
  const authored = node.authored ?? {};
  const clips =
    (cs.overflowX && cs.overflowX !== 'visible') ||
    (cs.overflowY && cs.overflowY !== 'visible') ||
    (cs.textOverflow && cs.textOverflow !== 'clip');
  if (clips && isFixedLength(authored['width']) && isFixedLength(authored['height']))
    return 'fixed';
  const linesHeight = lines * lineHeightPx;
  if (box.height > linesHeight + 2) {
    // Taller than its lines. Top-aligned text in a box sized by the author
    // only matters when something depends on the box (vertical alignment);
    // keep the box in every case so layout stays put.
    return 'fixed';
  }
  void verticalAlign;
  const ws = cs.whiteSpace ?? 'normal';
  // A nowrap line hugs, unless the author gave the box a width it fits in
  // (a centred label in a 144px button): that box and its text-align are
  // the design, so it is a fixed-width text (rule 6).
  if ((ws === 'nowrap' || ws === 'pre') && !fitsAuthoredWidth(node, box)) return 'auto-width';
  if (lines > paragraphs) return 'auto-height';
  if (node.textWidth !== undefined && box.width - node.textWidth <= 2) return 'auto-width';
  if (node.textWidth === undefined && !isFixedLength(authored['width'])) return 'auto-width';
  return 'auto-height';
}

export interface BuildTextOptions {
  catalog?: FontCatalog;
  /** Override (e.g. from chip-split). */
  verticalAlign?: VerticalAlign;
}

/** Text element → Penpot `content` + grow type + text box. */
export function buildText(node: MeasuredNode, opts: BuildTextOptions = {}): BuiltText {
  const cs = node.computedStyle;
  const warnings: string[] = [];
  const warn = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };

  // background-clip:text with a gradient → gradient text fill.
  let gradientFills: TextFill[] | null = null;
  if (cs.backgroundClip === 'text' && cs.backgroundImage && cs.backgroundImage !== 'none') {
    const layer = splitTopLevel(cs.backgroundImage)[0] ?? '';
    const g = gradientFillFromBackgroundImage(layer, {
      width: node.rect.width,
      height: node.rect.height,
    });
    if (g?.fillColorGradient) {
      gradientFills = [
        {
          gradient: {
            ...g.fillColorGradient,
            stops: g.fillColorGradient.stops.map((s) => ({ ...s, color: s.color.toLowerCase() })),
          } as TextFill['gradient'],
        },
      ];
    }
  }

  const runs: TextRun[] = node.textRuns ?? [
    { text: node.textContent ?? '', style: runStyleOf(cs) },
  ];
  const rootStyle = leafStyle(runStyleOf(cs), gradientFills, () => undefined);

  // Runs → leaves (adjacent runs with the same style merged); `\n` = new paragraph.
  const leaves: TextLeafModel[] = [];
  for (const run of runs) {
    const style = leafStyle(run.style, gradientFills, warn);
    const last = leaves[leaves.length - 1];
    if (
      last &&
      run.text !== '\n' &&
      !last.text.endsWith('\n') &&
      sameStyle(last.style ?? {}, style)
    ) {
      last.text += run.text;
    } else if (run.text === '\n' && last) {
      last.text += '\n';
    } else {
      leaves.push({ text: run.text, style });
    }
  }
  if (leaves.length === 0) leaves.push({ text: '', style: rootStyle });
  const paragraphs = leaves.reduce((n, l) => n + (l.text.match(/\n/g)?.length ?? 0), 1);

  const flexAlign = flexTextAlignment(cs);
  const verticalAlign = opts.verticalAlign ?? flexAlign.verticalAlign ?? 'top';
  const paragraph = {
    align: alignOf(cs, flexAlign),
    direction: cs.direction === 'rtl' ? ('rtl' as const) : ('ltr' as const),
    leaves,
  };
  // Line height: the authored one (computed px / font size), or for
  // `normal` the line box Chromium used, per paragraph.
  const used =
    (!cs.lineHeight || cs.lineHeight === 'normal') && node.textLineHeights?.length
      ? node.textLineHeights
      : null;
  const split = used ? normalizeParagraphs([paragraph]) : null;
  const ratios = split && used ? paragraphLineHeights(split, used) : [lineHeightRatio(cs)];
  const lineHeight = ratios[0]!;
  const model: TextModel = {
    verticalAlign,
    style: { ...rootStyle, lineHeight },
    paragraphs:
      split && ratios.some((r) => r !== lineHeight)
        ? split.map((p, i) => ({ ...p, style: { lineHeight: ratios[i]! } }))
        : [paragraph],
  };
  // penpot-text names the family it fell back to; also name the one the
  // author asked for when a list skipped it (`"Brand Font", serif`).
  const families = new Set(leaves.map((l) => String(l.style?.fontFamily ?? '')));
  const substitutions: BuiltText['substitutions'] = [];
  for (const fam of families) {
    const first = splitFamilyList(fam)[0];
    if (!first || first === DEFAULT_FAMILY) continue;
    const r = resolveFont({ family: fam }, opts.catalog);
    if (
      r.font.family.toLowerCase() !== first.toLowerCase() &&
      r.font.name.toLowerCase() !== first.toLowerCase() &&
      r.fontId !== first
    ) {
      substitutions.push({ requested: first, used: r.font.name });
    }
  }
  const built = buildTextContent(model, opts.catalog ? { catalog: opts.catalog } : {});
  // penpot-text says the same of the families above ("font family … is not
  // available in Penpot; using …"): reported once, by the caller.
  for (const w of built.warnings)
    if (!(substitutions.length && /^font family .* is not available in Penpot/.test(w))) warn(w);

  const padding = {
    top: px(cs.paddingTop) + px(cs.borderTopWidth),
    right: px(cs.paddingRight) + px(cs.borderRightWidth),
    bottom: px(cs.paddingBottom) + px(cs.borderBottomWidth),
    left: px(cs.paddingLeft) + px(cs.borderLeftWidth),
  };
  const box: MeasuredRect = {
    x: node.rect.x + padding.left,
    y: node.rect.y + padding.top,
    width: Math.max(0.01, node.rect.width - padding.left - padding.right),
    height: Math.max(0.01, node.rect.height - padding.top - padding.bottom),
  };
  const lineHeightPx = used
    ? used.reduce((a, b) => a + b, 0) / used.length
    : lineHeight * (px(cs.fontSize) || 14);
  const growType = inferGrowType(node, box, paragraphs, lineHeightPx, verticalAlign);
  return {
    content: built.content,
    growType,
    box,
    padding,
    wrapped: (node.textLines ?? paragraphs) > paragraphs,
    warnings,
    substitutions,
  };
}
