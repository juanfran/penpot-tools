/**
 * `data-strokes`: the strokes after the first. CSS shows one stroke (the
 * first: `border` when inner / center, a `box-shadow` ring when outer, a
 * path's `stroke`); Penpot layers can have more. They are printed as a list,
 * top first (Penpot's order: `strokes[1]`, `strokes[2]`…), one entry each:
 *
 *   data-strokes="outer 6px solid rgba(0, 0, 255, 0.5), center 2px dashed #22c55e"
 *
 * An entry is `<alignment> <width> <style> <paint>` in any order, plus
 * `cap-start:<cap>` / `cap-end:<cap>` on paths. Alignment `inner | center |
 * outer` (default center), style `solid | dashed | dotted | mixed | none`
 * (default solid), paint a CSS colour or a `linear-` / `radial-gradient()`
 * (on the layer's box, as `background`). A patch keeps an entry whose text did
 * not change exactly as stored (library colour, per-side widths, image); a
 * changed or new entry is the stroke it says.
 */
import { splitTopLevel, parsePx, parseColor, round } from './css.ts';
import { gradientCss, parseGradient, type MapContext } from './map.ts';
import type { Rec } from './shapes.ts';

const ALIGNMENTS = new Set(['inner', 'center', 'outer']);
const STYLES = new Set(['solid', 'dashed', 'dotted', 'mixed', 'none']);
export const STROKE_CAPS = new Set([
  'round',
  'square',
  'line-arrow',
  'triangle-arrow',
  'square-marker',
  'circle-marker',
  'diamond-marker',
]);

function colorCss(hex: string, opacity: number): string {
  const h = hex.toLowerCase();
  if (opacity >= 1) return h;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${round(opacity, 3)})`;
}

/** One stroke as a `data-strokes` entry. */
export function formatStroke(
  s: Rec,
  box?: { width: number; height: number; renderer?: 'wasm' | 'svg' },
): string {
  const parts = [
    String(s['strokeAlignment'] ?? 'center'),
    `${round(Number(s['strokeWidth'] ?? 1), 3)}px`,
    String(s['strokeStyle'] ?? 'solid'),
  ];
  const g = s['strokeColorGradient'] as Rec | undefined;
  if (g) parts.push(gradientCss(g, box));
  else if (s['strokeImage']) parts.push('image');
  else parts.push(colorCss(String(s['strokeColor'] ?? '#000000'), Number(s['strokeOpacity'] ?? 1)));
  if (s['strokeCapStart']) parts.push(`cap-start:${String(s['strokeCapStart'])}`);
  if (s['strokeCapEnd']) parts.push(`cap-end:${String(s['strokeCapEnd'])}`);
  return parts.join(' ');
}

/** The `data-strokes` value of a layer, or undefined when it has one stroke or none. */
export function formatExtraStrokes(
  strokes: readonly Rec[] | undefined,
  box?: { width: number; height: number; renderer?: 'wasm' | 'svg' },
): string | undefined {
  if (!strokes || strokes.length < 2) return undefined;
  return strokes
    .slice(1)
    .map((s) => formatStroke(s, box))
    .join(', ');
}

export function splitStrokeEntries(value: string | undefined): string[] {
  if (value === undefined) return [];
  return splitTopLevel(value, ',')
    .map((e) => e.trim())
    .filter(Boolean);
}

const normEntry = (e: string) =>
  e
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .toLowerCase();

/** One entry → a stroke, or null (the problem is pushed to `ctx.errors`). */
export function parseStrokeEntry(entry: string, ctx: MapContext, keep?: Rec): Rec | null {
  const s: Rec = { strokeAlignment: 'center', strokeStyle: 'solid', strokeWidth: 1 };
  let paint = false;
  for (const tok of splitTopLevel(entry, ' ')
    .map((t) => t.trim())
    .filter(Boolean)) {
    const low = tok.toLowerCase();
    const cap = /^cap-(start|end):(.+)$/.exec(low);
    if (cap) {
      if (!STROKE_CAPS.has(cap[2]!)) {
        ctx.errors.push(
          `${ctx.label}: data-strokes "${entry}": cap "${cap[2]}" is not one of ${[...STROKE_CAPS].join(', ')}`,
        );
        return null;
      }
      s[cap[1] === 'start' ? 'strokeCapStart' : 'strokeCapEnd'] = cap[2];
      continue;
    }
    if (ALIGNMENTS.has(low)) {
      s['strokeAlignment'] = low;
      continue;
    }
    if (STYLES.has(low)) {
      s['strokeStyle'] = low;
      continue;
    }
    const px = /^-?[\d.]/.test(low) ? parsePx(low) : null;
    if (px !== null) {
      if (px < 0) {
        ctx.errors.push(`${ctx.label}: data-strokes "${entry}": a stroke width cannot be negative`);
        return null;
      }
      s['strokeWidth'] = px;
      continue;
    }
    if (low === 'image' && keep?.['strokeImage']) {
      s['strokeImage'] = structuredClone(keep['strokeImage']);
      s['strokeOpacity'] = keep['strokeOpacity'] ?? 1;
      paint = true;
      continue;
    }
    if (/gradient\(/.test(low)) {
      const g = parseGradient(tok, ctx);
      if (!g) return null;
      s['strokeColorGradient'] = g;
      s['strokeOpacity'] = 1;
      paint = true;
      continue;
    }
    const c = parseColor(tok);
    if (c) {
      s['strokeColor'] = c.hex;
      s['strokeOpacity'] = round(c.alpha);
      paint = true;
      continue;
    }
    ctx.errors.push(
      `${ctx.label}: data-strokes "${entry}": "${tok}" is not an alignment (inner|center|outer), a width (px), a style (solid|dashed|dotted|mixed|none), a colour or a gradient`,
    );
    return null;
  }
  if (!paint) {
    ctx.errors.push(`${ctx.label}: data-strokes "${entry}" has no colour`);
    return null;
  }
  return s;
}

/**
 * The strokes a `data-strokes` value asks for, given the value read before
 * (`was`) and the strokes it showed (`stored`): an entry whose text is one of
 * the old entries keeps that stored stroke verbatim; any other is parsed.
 */
export function reconcileStrokes(
  now: string | undefined,
  was: string | undefined,
  stored: readonly Rec[],
  ctx: MapContext,
): Rec[] | null {
  const before = splitStrokeEntries(was).map(normEntry);
  const used = new Set<number>();
  const out: Rec[] = [];
  let ok = true;
  const entries = splitStrokeEntries(now);
  entries.forEach((e, i) => {
    const n = normEntry(e);
    const j =
      before[i] === n && !used.has(i) ? i : before.findIndex((b, k) => b === n && !used.has(k));
    if (j >= 0 && stored[j]) {
      used.add(j);
      out.push(structuredClone(stored[j]!));
      return;
    }
    const s = parseStrokeEntry(e, ctx, stored[i]);
    if (s) out.push(s);
    else ok = false;
  });
  return ok ? out : null;
}
