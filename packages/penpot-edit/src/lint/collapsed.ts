/**
 * `collapsed-layer` (error): a visible layer with (next to) no width or
 * height, its content gone from the design:
 *
 * - a board less than 1px wide or tall that holds visible layers (a hugging
 *   board around `fill` children Penpot sized to 0.01, a grid track nothing
 *   holds), or an empty one that paints itself and is under 0.1px (a 0.5px
 *   hairline is drawn on purpose);
 * - any other layer that paints (fill, stroke, text, image) at under 0.1px
 *   on an axis: a `fill` layout item whose siblings took the whole board
 *   (fixed sizes, min sizes, gaps, margins), which Penpot sizes to 0.01.
 *   Paths and booleans are skipped unless they fill that axis (a straight
 *   line has no height on purpose).
 *
 * A `fill` item of a flex board that hugs that axis, or of a grid, is left
 * to `outside-parent` (its fill-in-hug / auto-track lines say why). The message names what
 * took the space, the fix how to give it back.
 */
import { boxOf, fmt, hasLayout, isBoard, type LintContext, type Rec } from './context.ts';
import { fillCanRender, strokeDrawn } from './paint.ts';

export type Axis = 'h' | 'v';
export const SIZING = { h: 'layoutItemHSizing', v: 'layoutItemVSizing' } as const;
export const MIN = { h: 'layoutItemMinW', v: 'layoutItemMinH' } as const;
export const WORD = { h: 'width', v: 'height' } as const;
/** Under this a non-board layer counts as collapsed (Penpot's floor is 0.01). */
const GONE = 0.1;
const NAMES = 3;

export function checkCollapsed(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (ctx.invisible(s)) continue;
    const b = boxOf(s);
    if (!b) continue;
    if (isBoard(s)) {
      if (b.width >= 1 && b.height >= 1) continue;
      const visible = visibleInside(ctx, s);
      // without visible layers: an empty board that paints, gone (a 0.5px
      // hairline paints on purpose; one around collapsed layers is theirs)
      const empty = !ctx.children(String(s['id'])).length;
      if (!visible && (!empty || !paints(s) || (b.width >= GONE && b.height >= GONE))) continue;
      const axes = collapsedAxes(b, visible ? 1 : GONE);
      if (!visible && explainedElsewhere(ctx, s, axes)) continue;
      const why = cause(ctx, s, axes);
      ctx.report(
        'collapsed-layer',
        'error',
        s,
        `collapsed to ${fmt(b.width)}×${fmt(b.height)} (${axes.map((a) => WORD[a]).join(' and ')})${
          visible ? ` around ${visible} visible layer${visible === 1 ? '' : 's'}` : ''
        }${why ? `: ${why.reason}` : ''}`,
        {
          fix:
            why?.fix ??
            'give it a fixed size, or let one of its children hug its content so it sizes the board',
        },
      );
      continue;
    }
    if (b.width >= GONE && b.height >= GONE) continue;
    const t = s['type'];
    if (t === 'group') continue;
    let axes = collapsedAxes(b, GONE);
    if (t === 'path' || t === 'bool' || t === 'svg-raw')
      axes = axes.filter((a) => s[SIZING[a]] === 'fill');
    if (!axes.length || !paints(s)) continue;
    if (explainedElsewhere(ctx, s, axes)) continue;
    const why = cause(ctx, s, axes);
    ctx.report(
      'collapsed-layer',
      'error',
      s,
      `collapsed to ${fmt(b.width)}×${fmt(b.height)} (${axes.map((a) => WORD[a]).join(' and ')}): ${
        why?.reason ?? 'nothing of it shows'
      }`,
      { fix: why?.fix ?? `give it a ${axes.map((a) => WORD[a]).join(' and ')} (edit resize)` },
    );
  }
}

/**
 * `outside-parent` explains it: a fill child of a hugging flex board
 * (fill-in-hug) or of a grid (its auto track that nothing sizes).
 */
function explainedElsewhere(ctx: LintContext, s: Rec, axes: Axis[]): boolean {
  const parent = ctx.parent(s);
  return (
    !!parent &&
    hasLayout(parent) &&
    !s['layoutItemAbsolute'] &&
    axes.every(
      (a) =>
        s[SIZING[a]] === 'fill' && (parent['layout'] === 'grid' || parent[SIZING[a]] === 'auto'),
    )
  );
}

const collapsedAxes = (b: { width: number; height: number }, under: number): Axis[] =>
  (['h', 'v'] as const).filter((a) => (a === 'h' ? b.width : b.height) < under);

/** It draws something of its own: a fill, a stroke, a text, an image. */
function paints(s: Rec): boolean {
  const t = s['type'];
  if (t === 'text' || t === 'image') return true;
  const fills = (s['fills'] as Rec[] | undefined) ?? [];
  if (
    fills.some((f) => Number(f['fillOpacity'] ?? 1) > 0) &&
    (t === 'rect' || t === 'circle' || t === 'frame' || fillCanRender(s))
  )
    return true;
  const strokes = (s['strokes'] as Rec[] | undefined) ?? [];
  return strokes.some((k) => Number(k['strokeOpacity'] ?? 1) > 0 && strokeDrawn(k));
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sizeOn = (s: Rec, a: Axis) => {
  const b = boxOf(s);
  return b ? (a === 'h' ? b.width : b.height) : 0;
};

/**
 * Why a `fill` layout item has nothing left, and how to give it room: in a
 * flex board on its main axis, what the siblings take (fixed sizes, the
 * other fill layers' min sizes, gaps and margins).
 */
function cause(ctx: LintContext, s: Rec, axes: Axis[]): { reason: string; fix: string } | null {
  const p = ctx.parent(s);
  if (!p || !hasLayout(p) || s['layoutItemAbsolute']) return null;
  const a = axes.find((x) => s[SIZING[x]] === 'fill');
  if (!a) return null;
  const w = WORD[a];
  const minFix = `give it a min ${w} (layoutItemMin${a === 'h' ? 'W' : 'H'})`;
  if (p['layout'] !== 'flex') return null;
  const main: Axis = String(p['layoutFlexDir'] ?? 'row').startsWith('row') ? 'h' : 'v';
  if (a !== main)
    return {
      reason: `it fills the ${w} of "${String(p['name'])}", which has none left for it`,
      fix: `${minFix}, or give "${String(p['name'])}" a ${w}`,
    };
  const pad = (p['layoutPadding'] as Record<string, number> | undefined) ?? {};
  const content =
    sizeOn(p, a) - (a === 'h' ? num(pad['p2']) + num(pad['p4']) : num(pad['p1']) + num(pad['p3']));
  const kids = ctx
    .children(String(p['id']))
    .filter((c) => !c['hidden'] && !c['layoutItemAbsolute']);
  const gap = (p['layoutGap'] as Record<string, number> | undefined) ?? {};
  const gaps = num(a === 'h' ? gap['columnGap'] : gap['rowGap']) * Math.max(0, kids.length - 1);
  const margin = (c: Rec) => {
    const m = (c['layoutItemMargin'] as Record<string, number> | undefined) ?? {};
    return a === 'h' ? num(m['m2']) + num(m['m4']) : num(m['m1']) + num(m['m3']);
  };
  const margins = kids.reduce((t, c) => t + margin(c), 0);
  const others = kids.filter((c) => c !== s);
  const fixed = others
    .filter((c) => c[SIZING[a]] !== 'fill')
    .map((c) => ({ c, v: sizeOn(c, a) }))
    .filter((x) => x.v >= 1)
    .sort((x, y) => y.v - x.v);
  const mins = others
    .filter((c) => c[SIZING[a]] === 'fill' && num(c[MIN[a]]) >= 1)
    .map((c) => ({ c, v: num(c[MIN[a]]) }))
    .sort((x, y) => y.v - x.v);
  const list = (xs: Array<{ c: Rec; v: number }>) =>
    `${xs
      .slice(0, NAMES)
      .map((x) => `"${String(x.c['name'])}" ${fmt(x.v)}px`)
      .join(', ')}${xs.length > NAMES ? ` +${xs.length - NAMES} more` : ''}`;
  const parts: string[] = [];
  if (fixed.length) parts.push(`fixed ${list(fixed)}`);
  if (mins.length) parts.push(`min ${w}s of the other fill layers ${list(mins)}`);
  if (gaps + margins >= 1) parts.push(`gaps and margins ${fmt(gaps + margins)}px`);
  const taken =
    fixed.reduce((t, x) => t + x.v, 0) + mins.reduce((t, x) => t + x.v, 0) + gaps + margins;
  const pname = String(p['name']);
  const grow = fixed.length
    ? `let ${fixed.length === 1 ? 'the fixed sibling' : 'a fixed sibling'} ${`"${String(fixed[0]!.c['name'])}"`} fill too (${SIZING[a]}: "fill", with a min ${w}) so it shrinks with "${pname}"`
    : `widen "${pname}"`;
  return {
    reason: `its siblings take the whole ${w} of "${pname}" (${parts.join('; ') || 'nothing'}: ${fmt(taken)} of ${fmt(Math.max(0, content))}px), so Penpot gives this fill layer its min ${w}`,
    fix: `${minFix}, or ${grow}`,
  };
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
