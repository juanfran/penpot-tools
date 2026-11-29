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
 *     outside (invisible); partly cut by an artwork board (an imported
 *     svg's viewport, an icon) → `info`: the crop is the drawing's.
 *
 *   - a fill child of a flex board that hugs on that axis, where Penpot
 *     gives it only its min size: on the main axis always, across when every
 *     flow child fills (the editor turns such a parent to fixed) →
 *     `warning` without a min size (it collapses), else `info`. A board
 *     that overflows because it fills across a hugging row / column (sized
 *     by its siblings, not its content) says so.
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

export function overhang(outer: Box, inner: Box): string {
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

type Axis = 'h' | 'v';
const SIZING = { h: 'layoutItemHSizing', v: 'layoutItemVSizing' } as const;
const WORD = { h: 'width', v: 'height' } as const;

const isFlex = (s: Rec | undefined): s is Rec => !!s && isBoard(s) && s['layout'] === 'flex';
const rowDir = (s: Rec) => String(s['layoutFlexDir'] ?? 'row').startsWith('row');
const flowKids = (ctx: LintContext, s: Rec) =>
  ctx.children(String(s['id'])).filter((c) => !c['hidden'] && !c['layoutItemAbsolute']);

/**
 * `s` fills `axis` across its flex parent, which hugs that axis: its size is
 * the line's (its siblings'), not its content. Returns the parent's name.
 */
function fillsAcrossHug(ctx: LintContext, s: Rec, axis: Axis): string | undefined {
  const p = ctx.parent(s);
  if (!isFlex(p) || s['layoutItemAbsolute'] || s[SIZING[axis]] !== 'fill') return undefined;
  if (p[SIZING[axis]] !== 'auto') return undefined;
  const main: Axis = rowDir(p) ? 'h' : 'v';
  return axis !== main ? String(p['name'] ?? '') : undefined;
}

/** Fill children Penpot can only give their min size (see the header). */
function checkFillInHug(ctx: LintContext, s: Rec): void {
  const p = ctx.parent(s);
  if (!isFlex(p) || s['layoutItemAbsolute'] || ctx.hidden(p)) return;
  const main: Axis = rowDir(p) ? 'h' : 'v';
  for (const axis of ['h', 'v'] as const) {
    if (s[SIZING[axis]] !== 'fill' || p[SIZING[axis]] !== 'auto') continue;
    const kids = flowKids(ctx, p);
    if (axis !== main && !kids.every((c) => c[SIZING[axis]] === 'fill')) continue;
    const minOf = (c: Rec) =>
      Number(c[axis === 'h' ? 'layoutItemMinW' : 'layoutItemMinH'] ?? 0) || 0;
    // Main axis: its own min; across: the line is the largest min of all.
    const min = axis === main ? minOf(s) : Math.max(0, ...kids.map(minOf));
    const w = WORD[axis];
    ctx.report(
      'outside-parent',
      min > 0 ? 'info' : 'warning',
      s,
      `fills ${w} in "${p['name']}" that hugs ${w}: ${
        min > 0
          ? `Penpot sizes it by min ${w}s (${fmt(min)}px), not its content`
          : `Penpot collapses it (no min ${w})`
      }`,
      {
        relatedId: String(p['id']) as never,
        attr: SIZING[axis],
        fix: `give "${p['name']}" a fixed ${w} (as the editor does), or size the child fix/auto`,
      },
    );
  }
}

export function checkOutsideParent(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (!ctx.hidden(s)) checkFillInHug(ctx, s);
  }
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
      const vertical = drawn.y < pb.y - TOL || drawn.y + drawn.height > pb.y + pb.height + TOL;
      const filled = fillsAcrossHug(ctx, parent, vertical ? 'v' : 'h');
      ctx.report(
        'outside-parent',
        'warning',
        s,
        `sticks out of layout board "${parent['name']}" (${overhang(pb, drawn)})${
          clips(parent) ? ': the overflow is clipped' : ''
        }`,
        {
          relatedId: String(parent['id']) as never,
          fix: filled
            ? `"${parent['name']}" fills ${vertical ? 'height' : 'width'} in "${filled}" that hugs: Penpot sizes it from its siblings, not its content; make it hug (auto) or fixed`
            : 'let it shrink (fill/auto sizing), or make the board hug or grow',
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
    } else if (ctx.isArtwork(board)) {
      // An artwork board (an imported <svg>, an icon) crops its drawing on
      // purpose, as the svg viewport does in the browser.
      ctx.report(
        'outside-parent',
        'info',
        s,
        `cropped by artwork board "${board['name']}" (${overhang(bb, box)} cut off, like an svg viewport)`,
        { relatedId: String(board['id']) as never },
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
