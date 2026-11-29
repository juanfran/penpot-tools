/**
 * `contrast`: WCAG 2.x contrast of every text colour against what is painted
 * under the text. The background is found by walking down the paint order
 * from the text: earlier siblings that cover the whole text box, then the
 * parent's own fill, then the parent's earlier siblings… until an opaque
 * solid layer (or the page background). Translucent layers are blended.
 * Gradients and images under the text stop the walk with an `info`.
 *
 * Thresholds (AA): 4.5:1, or 3:1 for large text (≥ 24px, or ≥ 18.66px at
 * weight ≥ 700). Below 3:1 is an `error`, between 3:1 and the threshold a
 * `warning`.
 */
import { ROOT_ID } from '../apply/util.ts';
import { blend, contrastRatio, parseHex, toHex, type Rgb } from './color.ts';
import { boxOf, contains, fmt, isRoot, type Box, type LintContext, type Rec } from './context.ts';
import { glyphBox, textLeaves } from './text.ts';

const WHITE: Rgb = { r: 255, g: 255, b: 255 };

type Layer =
  | { kind: 'solid'; color: Rgb; alpha: number; shape: Rec }
  | { kind: 'complex'; what: string; shape: Rec };

/** Source-over of `top` on `below` (both possibly translucent). */
function over(top: { color: Rgb; alpha: number }, below: { color: Rgb; alpha: number }) {
  const alpha = top.alpha + below.alpha * (1 - top.alpha);
  if (alpha <= 0) return { color: top.color, alpha: 0 };
  const mix = (a: number, b: number) => (a * top.alpha + b * below.alpha * (1 - top.alpha)) / alpha;
  return {
    color: {
      r: mix(top.color.r, below.color.r),
      g: mix(top.color.g, below.color.g),
      b: mix(top.color.b, below.color.b),
    },
    alpha,
  };
}

/**
 * Paint of one shape's fills (Penpot paints index 0 at the bottom), composed
 * into one layer. A gradient / image that is not hidden under an opaque solid
 * fill makes it `complex`.
 */
function fillLayer(s: Rec): Layer | null {
  if (s['type'] === 'image') return { kind: 'complex', what: 'image', shape: s };
  const fills = (s['fills'] as Rec[] | null | undefined) ?? [];
  const opacity = Number(s['opacity'] ?? 1);
  let acc: { color: Rgb; alpha: number } | null = null;
  for (let i = fills.length - 1; i >= 0; i--) {
    const f = fills[i]!;
    if (f['fillColorGradient']) return { kind: 'complex', what: 'gradient', shape: s };
    if (f['fillImage']) return { kind: 'complex', what: 'image', shape: s };
    const c = parseHex(f['fillColor']);
    const a = Number(f['fillOpacity'] ?? 1);
    if (!c || !(a > 0)) continue;
    const layer = { color: c, alpha: Math.min(1, a) };
    acc = acc ? over(acc, layer) : layer;
    if (acc.alpha >= 0.999) break;
  }
  if (!acc) return null;
  const alpha = acc.alpha * (Number.isFinite(opacity) ? opacity : 1);
  if (alpha <= 0) return null;
  return { kind: 'solid', color: acc.color, alpha, shape: s };
}

/** Shapes whose box is fully painted (a circle or path containing the box may not cover it). */
function paintsBox(s: Rec): boolean {
  const t = s['type'];
  return t === 'frame' || t === 'rect' || t === 'image';
}

export function backgroundLayers(ctx: LintContext, text: Rec, box: Box): Layer[] {
  const layers: Layer[] = [];
  let node = text;
  for (const parent of ctx.ancestors(text)) {
    const siblings = ctx.children(String(parent['id']));
    const idx = siblings.findIndex((c) => c['id'] === node['id']);
    for (let i = idx - 1; i >= 0; i--) {
      const sib = siblings[i]!;
      if (sib['hidden'] || !paintsBox(sib)) continue;
      const b = boxOf(sib);
      if (!b || !contains(b, box, 1)) continue;
      const l = fillLayer(sib);
      if (!l) continue;
      layers.push(l);
      if (l.kind === 'complex' || l.alpha >= 0.999) return layers;
    }
    if (!isRoot(parent)) {
      const l = fillLayer(parent);
      if (l) {
        layers.push(l);
        if (l.kind === 'complex' || l.alpha >= 0.999) return layers;
      }
    }
    node = parent;
  }
  return layers;
}

/**
 * A colour as the reader sees it: opaque as is, translucent with its alpha
 * and the colour it composites to (`#000000 @ 30% (≈ #b3b3b3)`).
 */
function shown(color: Rgb, alpha: number, composited: Rgb): string {
  if (alpha >= 0.995) return toHex(color);
  return `${toHex(color)} @ ${Math.round(alpha * 100)}% (≈ ${toHex(composited)})`;
}

function pageBackground(ctx: LintContext): Rgb {
  const page = ctx.file.data.pagesIndex[ctx.pageId] as unknown as Rec;
  const opts = page?.['options'] as Rec | undefined;
  const root = ctx.objects[ROOT_ID];
  const rootFill = (root?.['fills'] as Rec[] | undefined)?.[0];
  return parseHex(opts?.['background']) ?? parseHex(rootFill?.['fillColor']) ?? WHITE;
}

export function checkContrast(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (s['type'] !== 'text' || ctx.invisible(s)) continue;
    const box = glyphBox(s) ?? boxOf(s);
    if (!box) continue;
    const layers = backgroundLayers(ctx, s, box);
    const complex = layers.find((l) => l.kind === 'complex');
    if (complex && complex.kind === 'complex') {
      ctx.report(
        'contrast',
        'info',
        s,
        `not checked: text over a ${complex.what} ("${complex.shape['name']}")`,
        { relatedId: String(complex.shape['id']) as never },
      );
      continue;
    }
    let bg = pageBackground(ctx);
    for (const l of [...layers].reverse()) if (l.kind === 'solid') bg = blend(l.color, l.alpha, bg);
    const textOpacity = Number(s['opacity'] ?? 1);

    let worst: { ratio: number; need: number; color: string; size: number } | null = null;
    // The layer right under the text, when translucent, is named with its alpha.
    const top = layers[0]?.kind === 'solid' ? layers[0] : null;
    const bgShown = top ? shown(top.color, top.alpha, bg) : toHex(bg);
    let gradient = false;
    for (const leaf of textLeaves(s)) {
      if (!leaf.text.replace(/[\s ​]/g, '')) continue;
      const fill = leaf.fills?.[leaf.fills.length - 1];
      if (!fill) continue;
      if (fill['fillColorGradient'] || fill['fillImage']) {
        gradient = true;
        continue;
      }
      const c = parseHex(fill['fillColor']);
      if (!c) continue;
      const alpha =
        Number(fill['fillOpacity'] ?? 1) * (Number.isFinite(textOpacity) ? textOpacity : 1);
      const fg = blend(c, alpha, bg);
      const ratio = contrastRatio(fg, bg);
      const large = leaf.fontSize >= 24 || (leaf.fontSize >= 18.66 && leaf.fontWeight >= 700);
      const need = large ? 3 : 4.5;
      if (ratio >= need) continue;
      if (!worst || ratio / need < worst.ratio / worst.need)
        worst = { ratio, need, color: shown(c, alpha, fg), size: leaf.fontSize };
    }
    if (worst) {
      const bgShape = layers[0]?.shape;
      ctx.report(
        'contrast',
        worst.ratio < 3 ? 'error' : 'warning',
        s,
        `contrast ${fmt(worst.ratio)}:1 < ${worst.need}:1 (${worst.color} on ${bgShown}, ${fmt(worst.size)}px)`,
        {
          attr: 'fill',
          ...(bgShape ? { relatedId: String(bgShape['id']) as never } : {}),
        },
      );
    } else if (gradient) {
      ctx.report('contrast', 'info', s, 'not checked: gradient or image text fill', {
        attr: 'fill',
      });
    }
  }
}
