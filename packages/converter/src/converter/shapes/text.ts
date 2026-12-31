import type { TextLeaf, ParagraphNode, TextShape, Typography } from '../../penpot.types';
import type { ConverterContext, FontInfo } from '../types';
import { tag, escapeHtml } from '../utils/html';
import { mergeStyles } from '../utils/style';
import { hexOpacityToCss } from '../utils/color';
import { colorTokenVar } from '../tokens';
import { resolvePositionOutput } from '../visual/position';
import { baseStyles } from '../visual/base';
import { decl } from '../decl';

export function textLeafToStyles(
  leaf: TextLeaf,
  typographies?: Record<string, Typography>,
): string {
  const resolved: Partial<Typography & TextLeaf> = {};
  if (typographies && leaf.typographyRefId) {
    const typo = typographies[leaf.typographyRefId];
    if (typo) Object.assign(resolved, typo);
  }
  Object.assign(resolved, leaf);

  const parts: string[] = [];

  if (resolved.fontSize) parts.push(decl.fontSize(Number(resolved.fontSize)));
  if (resolved.fontWeight) parts.push(decl.fontWeight(resolved.fontWeight));
  if (resolved.fontFamily) {
    const fontFamily = resolved.fontFamily.replace(/^["']|["']$/g, '');
    parts.push(decl.fontFamily(`'${fontFamily}'`));
  }
  if (resolved.lineHeight) parts.push(decl.lineHeight(resolved.lineHeight));
  if (resolved.textAlign) {
    parts.push(decl.textAlign(resolved.textAlign as Parameters<typeof decl.textAlign>[0]));
  }
  if (resolved.fontStyle === 'italic') parts.push(decl.fontStyle('italic'));
  if (resolved.textDecoration === 'underline') parts.push(decl.textDecoration('underline'));
  if (resolved.textDecoration === 'line-through') parts.push(decl.textDecoration('line-through'));
  if (resolved.textTransform) {
    parts.push(
      decl.textTransform(resolved.textTransform as Parameters<typeof decl.textTransform>[0]),
    );
  }
  if (resolved.letterSpacing && resolved.letterSpacing !== '0') {
    parts.push(decl.letterSpacing(Number(resolved.letterSpacing)));
  }

  return parts.join(' ');
}

export function textLeafColorStyle(
  leaf: TextLeaf,
  fillTokenName?: string,
  tokens?: Map<string, string>,
  fallbackColor?: string,
): string {
  const fills = leaf.fills;
  if (fillTokenName) {
    const paint = fills?.[0];
    const v =
      paint?.fillColorGradient || paint?.fillImage
        ? undefined
        : colorTokenVar(fillTokenName, tokens, paint?.fillColor, paint?.fillOpacity);
    if (v) return decl.color(v);
  }
  if (!fills || fills.length === 0) {
    return fallbackColor ? decl.color(fallbackColor) : '';
  }
  const first = fills[0];
  if (!first.fillColor) return fallbackColor ? decl.color(fallbackColor) : '';
  const cssColor = hexOpacityToCss(first.fillColor, first.fillOpacity);
  return decl.color(cssColor);
}

const DEFAULT_LINE_HEIGHT = 1.2;

// Font metrics that size the paragraph's CSS line-box "strut".
const STRUT_KEYS = [
  'fontId',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
] as const;

/**
 * Picks the leaf whose font metrics the `<p>` should carry.
 *
 * Penpot keeps stale typography on the paragraph node (e.g. `fontSize: 21`
 * while every leaf is 16px) and ignores it when laying out lines — only the
 * leaves size each line. In CSS, though, the `<p>`'s own font-size and
 * line-height define a strut that every line box must contain, so a stale
 * 21px paragraph inflates 16px lines and the text overflows its box.
 *
 * Returns the text-bearing leaf (any leaf for an empty paragraph) with the
 * smallest line box, so the strut never makes a line taller than its leaves.
 */
function strutLeaf(para: ParagraphNode): TextLeaf {
  const withText = para.children.filter((leaf) => leaf.text !== '');
  const candidates = withText.length > 0 ? withText : para.children;
  const lineBox = (leaf: TextLeaf): number => {
    const size = Number(leaf.fontSize ?? para.fontSize);
    const lh = Number(leaf.lineHeight ?? para.lineHeight ?? DEFAULT_LINE_HEIGHT);
    return Number.isFinite(size) && size > 0 ? size * lh : Infinity;
  };
  return candidates.reduce((best, leaf) => (lineBox(leaf) < lineBox(best) ? leaf : best));
}

export function renderParagraph(
  para: ParagraphNode,
  fillTokenName?: string,
  tokens?: Map<string, string>,
  fallbackColor?: string,
  compact = false,
): string {
  const paraLeaf: TextLeaf = { text: '', ...para };
  const strut = strutLeaf(para);
  for (const key of STRUT_KEYS) {
    if (strut[key] !== undefined) paraLeaf[key] = strut[key];
  }
  const paraBaseStyle = textLeafToStyles(paraLeaf);
  const firstLeaf = para.children[0];
  const paraColorStyle = firstLeaf
    ? textLeafColorStyle(firstLeaf, fillTokenName, tokens, fallbackColor)
    : '';
  const paraStyle = mergeStyles(paraBaseStyle, paraColorStyle);

  const hasText = para.children.some((leaf) => leaf.text !== '');
  const inner = hasText
    ? para.children
        .map((leaf) => {
          const leafBaseStyle = textLeafToStyles(leaf);
          const leafColorStyle = textLeafColorStyle(leaf, fillTokenName, tokens, fallbackColor);
          const leafStyle = mergeStyles(leafBaseStyle, leafColorStyle);
          const escapedText = escapeHtml(leaf.text);

          if (leafStyle === paraStyle) return escapedText;
          const spanStyle = compact ? styleDiff(leafStyle, paraStyle) : leafStyle;
          if (compact && !spanStyle) return escapedText;

          return tag('span', { style: spanStyle || undefined }, escapedText);
        })
        .join('')
    : '<br />';

  // on the paragraph alone, where Penpot reads it
  const style =
    para.textDirection === 'rtl' ? mergeStyles(paraStyle, 'direction: rtl;') : paraStyle;
  return tag('p', { style: style || undefined }, inner);
}

/**
 * The declarations of a span's style its paragraph doesn't already give it:
 * every leaf property is inherited (or, for `text-decoration`, painted
 * through) from the `<p>`, and `text-align` does nothing on an inline span.
 */
function styleDiff(leafStyle: string, paraStyle: string): string {
  const para = new Set(
    paraStyle
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean),
  );
  return leafStyle
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d && !para.has(d) && !d.startsWith('text-align:'))
    .map((d) => `${d};`)
    .join(' ');
}

function collectLeafFont(
  leaf: TextLeaf,
  collector: Map<string, FontInfo>,
  typographies?: Record<string, Typography>,
): void {
  const resolved: Partial<Typography & TextLeaf> = {};
  if (typographies && leaf.typographyRefId) {
    const typo = typographies[leaf.typographyRefId];
    if (typo) Object.assign(resolved, typo);
  }
  Object.assign(resolved, leaf);

  if (!resolved.fontFamily) return;
  const key = `${resolved.fontFamily}|${resolved.fontWeight ?? ''}|${resolved.fontStyle ?? ''}`;
  if (!collector.has(key)) {
    collector.set(key, {
      fontId: resolved.fontId,
      fontFamily: resolved.fontFamily,
      fontWeight: resolved.fontWeight,
      fontStyle: resolved.fontStyle,
    });
  }
}

function collectTextFonts(
  shape: TextShape,
  ctx: ConverterContext,
  typographies?: Record<string, Typography>,
): void {
  if (!ctx._fontCollector || !shape.content) return;
  for (const set of shape.content.children) {
    for (const para of set.children) {
      collectLeafFont({ text: '', ...para }, ctx._fontCollector, typographies);
      for (const leaf of para.children) {
        collectLeafFont(leaf, ctx._fontCollector, typographies);
      }
    }
  }
}

export function renderText(shape: TextShape, ctx: ConverterContext): string {
  collectTextFonts(shape, ctx);
  const base = baseStyles(shape, ctx);
  const posStyle = resolvePositionOutput(shape, ctx);

  const sizeParts: string[] = [];
  if (shape.width !== undefined) sizeParts.push(decl.width(shape.width));
  if (shape.height !== undefined) sizeParts.push(decl.height(shape.height));
  const sizeStyle = sizeParts.join(' ');

  const noWrapStyle = shape.growType === 'auto-width' ? decl.whiteSpace('nowrap') : '';

  const verticalAlign = shape.content?.verticalAlign;
  const verticalAlignStyle =
    verticalAlign === 'center'
      ? [decl.display('flex'), decl.flexDirection('column'), decl.justifyContent('center')].join(
          ' ',
        )
      : verticalAlign === 'bottom'
        ? [
            decl.display('flex'),
            decl.flexDirection('column'),
            decl.justifyContent('flex-end'),
          ].join(' ')
        : '';

  const style = ctx._parentIsLayout
    ? mergeStyles(posStyle, noWrapStyle, verticalAlignStyle, base)
    : mergeStyles(posStyle, sizeStyle, noWrapStyle, verticalAlignStyle, base);

  const fillTokenName = shape.appliedTokens?.fill;

  const shapeHasFill = (shape.fills ?? []).some((f) => f.fillColor);
  const firstStroke = (shape.strokes ?? [])[0];
  const strokeFallbackColor =
    !shapeHasFill && firstStroke?.strokeColor
      ? hexOpacityToCss(firstStroke.strokeColor, firstStroke.strokeOpacity)
      : undefined;

  let inner = '';
  if (shape.content) {
    inner = shape.content.children
      .flatMap((set) => set.children)
      .map((para) =>
        renderParagraph(para, fillTokenName, ctx.tokens, strokeFallbackColor, ctx.compact),
      )
      .join('');
  }

  return tag(
    ctx.tagOverride?.(shape) ?? 'div',
    { 'data-id': shape.id, 'data-type': shape.type, style: style || undefined },
    inner,
  );
}
