/**
 * Differential measurement.
 *
 * The planner builds two documents with the same normalisation: the current
 * design (as the serializer renders it) and the requested one. Both are laid
 * out by html-to-penpot's sandboxed Chromium (`measureHtml`: no JS, no
 * network). For every layer, `new box − old box` is applied to the stored
 * geometry, so whatever Chromium and Penpot do differently (text metrics,
 * rounding) cancels out and only what really moved, moves.
 *
 * Normalisation (both documents):
 * - every element becomes a `<div data-mk="key">` holding only its layers
 *   (text runs, SVG and image content are dropped: their boxes are explicit);
 * - paint-only declarations are removed; transforms keep only `translate()`;
 * - hidden layers get `display:none`;
 * - boards that hug their content (`data-sizing` auto) lose that explicit
 *   width/height (`max-content`), so adding a child grows them as in Penpot;
 * - cross-axis `fill` children of a column stretch instead of using the
 *   converter's px width;
 * - texts whose content changed take the size Penpot's text layout gives
 *   (penpot-text), injected by the planner.
 */
import { measureHtml, type MeasuredNode } from '@penpot-tools/html-to-penpot';
import { escapeAttr } from './html.ts';
import { fmtPx, parsePx, serializeStyle, splitTopLevel, type DeclMap } from './css.ts';
import { PAINT_PROPS } from './dialect.ts';

export interface MeasureNode {
  key: string;
  style: DeclMap;
  children: MeasureNode[];
  /** Raw inner HTML (new texts measured by Chromium when no text measurer is given). */
  html?: string;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type MeasureFn = (html: string) => Promise<{ nodes: MeasuredNode[]; warnings: string[] }>;

/** The viewport width a markup patch is laid out in (media queries, `vw`). */
export const PATCH_VIEWPORT_WIDTH = 4000;

export const defaultMeasure: MeasureFn = (html) =>
  measureHtml({
    html,
    autoLoadFonts: false,
    maxWidth: PATCH_VIEWPORT_WIDTH,
    maxHeight: PATCH_VIEWPORT_WIDTH,
  });

const SENTINEL = '__mk_origin__';

const KEEP_OVERFLOW = new Set(['overflow']);

/** Declarations that matter for layout only. */
export function layoutOnly(style: DeclMap): DeclMap {
  const out: DeclMap = new Map();
  const translate = { x: 0, y: 0 };
  for (const [k, v] of style) {
    if (PAINT_PROPS.has(k) && !KEEP_OVERFLOW.has(k)) continue;
    if (
      k.startsWith('font') ||
      k.startsWith('text-') ||
      k === 'white-space' ||
      k === 'letter-spacing'
    )
      continue;
    if (k === 'transform') {
      // Only the converter's top-level `translate(x, y)` matters for layout;
      // it is folded into left/top so no transform reaches the measurer.
      for (const part of splitTopLevel(v, ' ')) {
        const m = /^translate\(\s*([^,)]+)\s*(?:,\s*([^)]+))?\)$/.exec(part);
        if (m) {
          translate.x += parsePx(m[1]) ?? 0;
          translate.y += parsePx(m[2] ?? '0') ?? 0;
        }
      }
      continue;
    }
    out.set(k, v);
  }
  if (translate.x || translate.y) {
    out.set('left', fmtPx((parsePx(out.get('left')) ?? 0) + translate.x));
    out.set('top', fmtPx((parsePx(out.get('top')) ?? 0) + translate.y));
  }
  return out;
}

export function measureDocument(roots: readonly MeasureNode[]): string {
  const sentinel = `<div data-mk="${SENTINEL}" style="position:absolute;left:0;top:0;width:1px;height:1px"></div>`;
  const print = (n: MeasureNode): string => {
    const s = serializeStyle(n.style);
    return `<div data-mk="${escapeAttr(n.key)}"${s ? ` style="${escapeAttr(s)}"` : ''}>${n.html ?? ''}${n.children.map(print).join('')}</div>`;
  };
  return sentinel + roots.map(print).join('');
}

/** Boxes relative to the document origin (the sentinel), by key. */
export async function measureBoxes(
  roots: readonly MeasureNode[],
  measure: MeasureFn = defaultMeasure,
): Promise<{ boxes: Map<string, Box>; warnings: string[] }> {
  const html = measureDocument(roots);
  const { nodes, warnings } = await measure(html);
  const boxes = new Map<string, Box>();
  let origin = { x: 0, y: 0 };
  for (const n of nodes) {
    const key = n.dataAttrs['data-mk'];
    if (key === SENTINEL) origin = { x: n.rect.x, y: n.rect.y };
  }
  for (const n of nodes) {
    const key = n.dataAttrs['data-mk'];
    if (!key || key === SENTINEL) continue;
    boxes.set(key, {
      x: n.rect.x - origin.x,
      y: n.rect.y - origin.y,
      width: n.rect.width,
      height: n.rect.height,
    });
  }
  // Network/sandbox notes are irrelevant here (we load nothing).
  return { boxes, warnings: warnings.filter((w) => !/blocked request|webfont|font/i.test(w)) };
}

/** Round to 1/100 px and drop float noise. */
export function snap(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}
