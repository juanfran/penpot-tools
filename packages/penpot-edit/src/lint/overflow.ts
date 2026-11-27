/**
 * `text-overflow`:
 *   - a `fixed` text whose glyphs (stored `positionData`, else a penpot-text
 *     measurement in `lintDesignAsync`) do not fit its box → `warning`
 *     (Penpot draws them outside the box: they overlap whatever is below);
 *   - any text whose glyphs (or box) are cut by an ancestor board that clips
 *     its content → `error` (part of the text is invisible).
 *
 * Whitespace-only runs (an empty trailing paragraph) do not count. A text
 * without position data and without a measurement is only checked against
 * clipping boards with its box.
 */
import {
  boxOf,
  clips,
  contains,
  fmt,
  intersection,
  isRotated,
  type Box,
  type LintContext,
  type Rec,
} from './context.ts';
import { glyphBox } from './text.ts';

/** Size of the content as measured by penpot-text (async lint only). */
export interface MeasuredSize {
  width: number;
  height: number;
}

function selrectOf(s: Rec): Box | null {
  const sr = s['selrect'] as Box | undefined;
  if (sr && typeof sr.x === 'number')
    return { x: sr.x, y: sr.y, width: sr.width, height: sr.height };
  return boxOf(s);
}

function contentBox(s: Rec, box: Box, measured: MeasuredSize | undefined): Box | null {
  const g = glyphBox(s);
  if (g) return g;
  if (!measured) return null;
  const valign = (s['content'] as Rec | null | undefined)?.['verticalAlign'];
  const free = box.height - measured.height;
  const dy = valign === 'center' ? free / 2 : valign === 'bottom' ? free : 0;
  return { x: box.x, y: box.y + dy, width: measured.width, height: measured.height };
}

export function checkTextOverflow(ctx: LintContext, measured: Map<string, MeasuredSize>): void {
  for (const s of ctx.scope) {
    if (s['type'] !== 'text' || ctx.hidden(s)) continue;
    const box = selrectOf(s);
    if (!box) continue;
    const id = String(s['id']);
    const content = contentBox(s, box, measured.get(id));

    if ((s['growType'] ?? 'fixed') === 'fixed' && content) {
      const pd = (s['positionData'] as Rec[] | undefined) ?? [];
      const lineH = Math.min(...pd.map((p) => Number(p['height'])).filter((h) => h > 0), 20);
      const tolY = Math.max(2, lineH * 0.25);
      const tolX = 2;
      const over = {
        right: content.x + content.width - (box.x + box.width),
        bottom: content.y + content.height - (box.y + box.height),
        left: box.x - content.x,
        top: box.y - content.y,
      };
      const parts: string[] = [];
      if (over.bottom > tolY || over.top > tolY)
        parts.push(`${fmt(content.height)}px of text in a ${fmt(box.height)}px tall box`);
      if (over.right > tolX || over.left > tolX)
        parts.push(`${fmt(content.width)}px wide in a ${fmt(box.width)}px box`);
      if (parts.length) {
        const fix =
          over.bottom > tolY || over.top > tolY
            ? `growType: auto-height (or height ≥ ${Math.ceil(content.height)})`
            : `width ≥ ${Math.ceil(content.width)}`;
        ctx.report('text-overflow', 'warning', s, `text overflows its box: ${parts.join(', ')}`, {
          attr: 'growType',
          fix,
        });
      }
    }

    // Clipping boards: only axis-aligned geometry can be compared.
    if (isRotated(s)) continue;
    // What can be cut is the glyphs (a fixed text's empty area is invisible).
    const visible = content ?? box;
    for (const a of ctx.ancestors(s)) {
      if (!clips(a)) continue;
      if (isRotated(a)) break;
      const ab = boxOf(a);
      if (!ab) break;
      if (contains(ab, visible, 1)) continue;
      const inter = intersection(ab, visible);
      const msg = inter
        ? `text cut by board "${a['name']}" (clips content)`
        : `text outside board "${a['name']}" that clips it: invisible`;
      ctx.report('text-overflow', 'error', s, msg, {
        relatedId: String(a['id']) as never,
        fix: 'move/resize the text inside the board, or let the board show its content',
      });
      break;
    }
  }
}
