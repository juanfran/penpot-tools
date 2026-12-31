/** Reading text shapes: leaves with their inherited style, plain text, glyph extents. */
import type { Box, Rec } from './context.ts';

export interface LeafStyle {
  text: string;
  fills: Rec[] | undefined;
  fontSize: number;
  fontWeight: number;
  fontFamily?: string;
  typographyRefId?: unknown;
  /** The rest of the cascaded style, as stored (`lineHeight`, `letterSpacing`, `fontStyle`, `fontId`, …). */
  style: Rec;
}

const STYLE_KEYS = [
  'fills',
  'fontSize',
  'fontWeight',
  'fontFamily',
  'typographyRefId',
  'fontId',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
  'textDecoration',
] as const;

/** Every leaf of a text `content`, styles cascaded paragraph → leaf. */
export function textLeaves(shape: Rec): LeafStyle[] {
  const out: LeafStyle[] = [];
  const root = shape['content'] as Rec | null | undefined;
  if (!root || typeof root !== 'object') return out;
  const visit = (node: Rec, inherited: Rec) => {
    const style: Rec = { ...inherited };
    for (const k of STYLE_KEYS) if (node[k] !== undefined && node[k] !== null) style[k] = node[k];
    const children = node['children'] as Rec[] | undefined;
    if (typeof node['text'] === 'string' && !Array.isArray(children)) {
      const size = parseFloat(String(style['fontSize'] ?? '14'));
      const weight = parseInt(String(style['fontWeight'] ?? '400'), 10);
      out.push({
        text: node['text'],
        fills: style['fills'] as Rec[] | undefined,
        fontSize: Number.isFinite(size) ? size : 14,
        fontWeight: Number.isFinite(weight) ? weight : 400,
        ...(style['fontFamily'] !== undefined ? { fontFamily: String(style['fontFamily']) } : {}),
        ...(style['typographyRefId'] ? { typographyRefId: style['typographyRefId'] } : {}),
        style,
      });
      return;
    }
    for (const c of children ?? []) if (c && typeof c === 'object') visit(c, style);
  };
  // Shape-level fills are the legacy text colour.
  visit(root, shape['fills'] ? { fills: shape['fills'] } : {});
  return out;
}

export const BLANK = /[\s\u00a0\u200b]/g;
const TRAILING = /[\s\u00a0]+$/;

export function textOf(shape: Rec): string {
  return textLeaves(shape)
    .map((l) => l.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Upper bound of a space's advance, in em (monospace fonts: 0.6em). */
const SPACE_EM = 0.6;

/**
 * Bounds of the glyphs in `positionData` (y is the run's bottom, as Penpot
 * stores it), ignoring whitespace-only runs (an empty trailing paragraph is
 * not visible overflow). Null without position data.
 *
 * What is drawn, not the run boxes: a run's box is the font's content area
 * (ascent + descent), taller than the line box when the line height is
 * below ~1.3 (Space Grotesk, DM Mono at 1.1). Penpot stacks lines by line
 * height (a text whose lines fill its box exactly fits it), so each run
 * counts at most its line box, centred as CSS half-leading does. Trailing
 * spaces of a wrapped line hang past the box edge (CSS) and are invisible:
 * they do not count either (at most {@link SPACE_EM} per space).
 */
export function glyphBox(shape: Rec): Box | null {
  const pd = shape['positionData'] as Rec[] | null | undefined;
  if (!Array.isArray(pd) || pd.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pd) {
    const text = typeof p['text'] === 'string' ? p['text'] : undefined;
    if (text !== undefined && !text.replace(BLANK, '')) continue;
    const x = Number(p['x']);
    const y = Number(p['y']);
    let w = Number(p['width']);
    const h = Number(p['height']);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const size = parseFloat(String(p['fontSize'] ?? ''));
    const lineHeight = parseFloat(String(p['lineHeight'] ?? ''));
    const drawnH = size > 0 && lineHeight > 0 ? Math.min(h, size * lineHeight) : h;
    const mid = y - h / 2;
    const trailing = text?.match(TRAILING)?.[0].length ?? 0;
    if (trailing && size > 0) w = Math.max(0, w - trailing * size * SPACE_EM);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x + w);
    y0 = Math.min(y0, mid - drawnH / 2);
    y1 = Math.max(y1, mid + drawnH / 2);
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
