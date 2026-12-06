/**
 * Top-level layout of a markup import (`MeasureInput.tops`), Node side.
 *
 * `page` mode lays every in-flow top-level element out in a grid column of
 * its own (in the page, `headless.ts`): `justify-items: start`, so one
 * without a width takes its fit-content width, wrapping at the column's
 * width (`data-viewport`, else the import's track), and `width:100%` takes
 * that width. The walker then reads them one beside the other, each its
 * track wide; {@link packTops} moves each one (and everything in it) so they
 * sit side by side, `gap` apart, top-aligned at `at`, as a designer lays
 * boards out on the canvas.
 */
import type { MeasuredNode } from '../types';

/** `data-viewport="1440"`: the width a top-level element (a screen) is laid out in. */
export const VIEWPORT_ATTR = 'data-viewport';
/** Set on in-flow top-level elements measured hugging their content (`tops`). */
export const HUG_ATTR = 'data-penpot-hug';

/** A positive px width, else undefined. */
export function viewportOf(v: string | undefined | null): number | undefined {
  const n = v == null ? NaN : parseFloat(String(v).trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/** `<body data-viewport="N">`: the width every top-level element is laid out in. */
export function bodyViewport(html: string): number | undefined {
  const body = html.match(/<body\b[^>]*>/i)?.[0];
  return body ? viewportOf(body.match(/\bdata-viewport\s*=\s*["']?([\d.]+)/i)?.[1]) : undefined;
}

/** Every `data-viewport` value of the markup, distinct, in order. */
export function viewportsIn(html: string): number[] {
  const out: number[] = [];
  for (const m of html.matchAll(/\bdata-viewport\s*=\s*["']?([\d.]+)/gi)) {
    const v = viewportOf(m[1]);
    if (v !== undefined && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * Rects in page coordinates: every node shifted by `origin` (the walker's
 * content top-left), then each in-flow top-level element (`HUG_ATTR`) with its
 * subtree moved to its slot of the row: left to right in document order,
 * `gap` apart, its border box's top at `at.y`.
 */
export function packTops(
  nodes: readonly MeasuredNode[],
  origin: { x: number; y: number },
  at: { x: number; y: number },
  gap: number,
): MeasuredNode[] {
  const out = nodes.map((n) => ({
    ...n,
    rect: { ...n.rect, x: n.rect.x + origin.x, y: n.rect.y + origin.y },
  }));
  // The walk is pre-order: a top-level element's subtree runs up to the next one.
  const tops = out.filter((n) => n.parentIndex === null);
  let cursor = at.x;
  for (let t = 0; t < tops.length; t++) {
    const top = tops[t]!;
    if (top.dataAttrs[HUG_ATTR] === undefined) continue;
    const dx = cursor - top.rect.x;
    const dy = at.y - top.rect.y;
    const end = tops[t + 1]?.index ?? out.length;
    for (let i = top.index; i < end; i++) {
      const r = out[i]!.rect;
      out[i]!.rect = { ...r, x: r.x + dx, y: r.y + dy };
    }
    cursor += Math.ceil(top.rect.width - 0.01) + gap;
  }
  return out;
}
