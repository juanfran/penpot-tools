/**
 * `collapsed-board` (error): a board less than 1px wide or tall that holds
 * visible layers — a hugging board around `fill` children Penpot sized to
 * 0.01, a grid track nothing holds. Its content is clipped away, or drawn
 * over its neighbours with nothing to lay it out.
 */
import { boxOf, fmt, isBoard, type LintContext, type Rec } from './context.ts';

export function checkCollapsed(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (!isBoard(s) || ctx.hidden(s)) continue;
    const b = boxOf(s);
    if (!b || (b.width >= 1 && b.height >= 1)) continue;
    const visible = visibleInside(ctx, s);
    if (!visible) continue;
    const axis =
      b.width < 1 && b.height < 1 ? 'width and height' : b.width < 1 ? 'width' : 'height';
    ctx.report(
      'collapsed-board',
      'error',
      s,
      `collapsed to ${fmt(b.width)}×${fmt(b.height)} (${axis}) around ${visible} visible layer${visible === 1 ? '' : 's'}`,
      {
        fix: 'give it a fixed size, or let one of its children hug its content so it sizes the board',
      },
    );
  }
}

/** Visible layers with a box under `s` (at most 99 counted). */
function visibleInside(ctx: LintContext, s: Rec): number {
  let n = 0;
  const stack = [...ctx.children(String(s['id']))];
  while (stack.length && n < 99) {
    const c = stack.pop()!;
    if (c['hidden']) continue;
    const b = boxOf(c);
    if (b && b.width >= 1 && b.height >= 1) n++;
    stack.push(...ctx.children(String(c['id'])));
  }
  return n;
}
