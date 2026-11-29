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

export function textOf(shape: Rec): string {
  return textLeaves(shape)
    .map((l) => l.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bounds of the glyph runs in `positionData` (y is the run's bottom, as
 * Penpot stores it), ignoring whitespace-only runs (an empty trailing
 * paragraph is not visible overflow). Null without position data.
 */
export function glyphBox(shape: Rec): Box | null {
  const pd = shape['positionData'] as Rec[] | null | undefined;
  if (!Array.isArray(pd) || pd.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pd) {
    if (typeof p['text'] === 'string' && !p['text'].replace(/[\s ​]/g, '')) continue;
    const x = Number(p['x']);
    const y = Number(p['y']);
    const w = Number(p['width']);
    const h = Number(p['height']);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x + w);
    y0 = Math.min(y0, y - h);
    y1 = Math.max(y1, y);
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
