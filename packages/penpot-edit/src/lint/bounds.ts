/**
 * `outside-parent`: layers that do not sit inside the board that holds them.
 *
 *   - a flow child of a flex/grid board (not `layoutItemAbsolute`) whose box
 *     (a text: its glyphs) sticks out of the board by more than 2px →
 *     `warning` (the layout overflows: content too big, fixed sizes that do
 *     not fit);
 *   - an absolutely placed layer (child of a board without layout, or an
 *     absolute item of a layout board) cut by more than 2px by the nearest
 *     board that clips it → `warning` when partly cut, `error` when entirely
 *     outside (invisible).
 *
 * Texts are left to `text-overflow`, which compares their glyphs (not their
 * box) with clipping boards. Rotated layers and boards are skipped (their
 * axis-aligned box over-approximates), and so are hidden layers and the
 * page's top-level boards.
 */
import {
  boxOf,
  clips,
  contains,
  fmt,
  hasLayout,
  intersection,
  isBoard,
  isRoot,
  isRotated,
  type Box,
  type LintContext,
  type Rec,
} from './context.ts';
import { glyphBox } from './text.ts';

/** px a layer may stick out before it counts (anti-aliasing, rounding). */
const TOL = 2;

function overhang(outer: Box, inner: Box): string {
  const parts: string[] = [];
  const left = outer.x - inner.x;
  const top = outer.y - inner.y;
  const right = inner.x + inner.width - (outer.x + outer.width);
  const bottom = inner.y + inner.height - (outer.y + outer.height);
  if (left > TOL) parts.push(`${fmt(left)}px left`);
  if (right > TOL) parts.push(`${fmt(right)}px right`);
  if (top > TOL) parts.push(`${fmt(top)}px above`);
  if (bottom > TOL) parts.push(`${fmt(bottom)}px below`);
  return parts.join(', ');
}

/** Nearest ancestor board (through groups), or undefined at the page root. */
function containingBoard(ctx: LintContext, s: Rec): Rec | undefined {
  for (const a of ctx.ancestors(s)) {
    if (isRoot(a)) return undefined;
    if (isBoard(a)) return a;
  }
  return undefined;
}

export function checkOutsideParent(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (ctx.hidden(s) || isRotated(s)) continue;
    const parent = ctx.parent(s);
    if (!parent || isRoot(parent)) continue;
    const box = boxOf(s);
    if (!box || box.width <= 0 || box.height <= 0) continue;
    const absolute = !hasLayout(parent) || !!s['layoutItemAbsolute'];

    if (!absolute) {
      if (isRotated(parent)) continue;
      const pb = boxOf(parent);
      // A text's empty box area is invisible: compare its glyphs when known.
      const drawn = s['type'] === 'text' ? (glyphBox(s) ?? box) : box;
      if (!pb || contains(pb, drawn, TOL)) continue;
      ctx.report(
        'outside-parent',
        'warning',
        s,
        `sticks out of layout board "${parent['name']}" (${overhang(pb, drawn)})${
          clips(parent) ? ': the overflow is clipped' : ''
        }`,
        {
          relatedId: String(parent['id']) as never,
          fix: 'let it shrink (fill/auto sizing), or make the board hug or grow',
        },
      );
      continue;
    }

    if (s['type'] === 'text') continue; // text-overflow compares the glyphs
    const board = containingBoard(ctx, s);
    if (!board || !clips(board) || isRotated(board)) continue;
    const bb = boxOf(board);
    if (!bb || contains(bb, box, TOL)) continue;
    const visible = intersection(bb, box);
    if (!visible) {
      ctx.report(
        'outside-parent',
        'error',
        s,
        `outside board "${board['name']}" that clips it: invisible`,
        {
          relatedId: String(board['id']) as never,
          fix: 'move it inside the board, or let the board show its content',
        },
      );
    } else {
      ctx.report(
        'outside-parent',
        'warning',
        s,
        `clipped by board "${board['name']}" (${overhang(bb, box)} cut off)`,
        {
          relatedId: String(board['id']) as never,
          fix: 'move/resize it inside the board, or let the board show its content',
        },
      );
    }
  }
}
