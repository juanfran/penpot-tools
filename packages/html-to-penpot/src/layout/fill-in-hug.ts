/**
 * `fill` children of a board that hugs on the same axis.
 *
 * CSS sizes a hugging line from its items' content and then stretches them
 * (`align-items: stretch`, `flex-grow`). Penpot does not: a `fill` child only
 * contributes its minimum (`layoutItemMin*`, else 0.01) to its parent's
 * `auto` size (`geom/shapes/min_size_layout.cljc`, `types/shape/layout.cljc`
 * `child-min-height`). A hugging row whose items are all `fill` vertically
 * therefore collapses the moment Penpot lays it out again.
 *
 * So, per flex board that hugs on an axis:
 * - main axis: there is no free space to grow into; `fill` → content sizing;
 * - cross axis: when no other child reaches the line size, the largest
 *   `fill` child gets content sizing (it is what sizes the line, as in CSS);
 *   the others keep `fill` and stretch to it.
 *
 * Content sizing is `auto` for what can hug (boards with a layout, auto-sized
 * texts), else `fix` (the stored size).
 */
type Rec = Record<string, unknown>;

const TOL = 0.5;

function contentSizing(s: Rec, axis: 'h' | 'v'): 'auto' | 'fix' {
  if (s['type'] === 'frame' && s['layout']) return 'auto';
  if (s['type'] === 'text') {
    const g = s['growType'];
    if (g === 'auto-width') return 'auto';
    if (g === 'auto-height' && axis === 'v') return 'auto';
  }
  return 'fix';
}

function margins(s: Rec, axis: 'h' | 'v'): number {
  const m = s['layoutItemMargin'] as { m1: number; m2: number; m3: number; m4: number } | undefined;
  if (!m) return 0;
  return axis === 'h' ? m.m2 + m.m4 : m.m1 + m.m3;
}

export function resolveFillInHug(shapes: readonly Rec[]): void {
  const byId = new Map<unknown, Rec>(shapes.map((s) => [s['id'], s]));
  for (const p of shapes) {
    if (p['layout'] !== 'flex') continue;
    const row = String(p['layoutFlexDir'] ?? 'row').startsWith('row');
    const kids = ((p['shapes'] as unknown[]) ?? [])
      .map((id) => byId.get(id))
      .filter((k): k is Rec => !!k && !k['layoutItemAbsolute']);
    if (!kids.length) continue;
    for (const axis of ['h', 'v'] as const) {
      const key = axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing';
      if (p[key] !== 'auto') continue;
      const fills = kids.filter((k) => k[key] === 'fill');
      if (!fills.length) continue;
      const main = (axis === 'h') === row;
      if (main) {
        for (const k of fills) k[key] = contentSizing(k, axis);
        continue;
      }
      if (p['layoutWrapType'] === 'wrap') continue; // one line size per wrapped line
      const dim = axis === 'h' ? 'width' : 'height';
      const size = (k: Rec) => (k[dim] as number) + margins(k, axis);
      const pad = p['layoutPadding'] as { p1: number; p2: number; p3: number; p4: number };
      const line = (p[dim] as number) - (axis === 'h' ? pad.p2 + pad.p4 : pad.p1 + pad.p3);
      const others = kids.filter((k) => k[key] !== 'fill').map(size);
      if (others.length && Math.max(...others) >= line - TOL) continue;
      const largest = fills.reduce((a, b) => (size(b) > size(a) ? b : a));
      largest[key] = contentSizing(largest, axis);
    }
  }
}
