/**
 * `unintended-overlap`, for siblings of the page root or of a board without
 * flex/grid layout (in a layout board the flow places them; inside groups
 * and artwork boards — only vector shapes, e.g. an SVG import — overlapping
 * is how icons and illustrations are drawn):
 *
 *   - a shape fully covered by a later (upper) opaque rect / board / image
 *     sibling → `warning` (it cannot be seen). The idea comes from
 *     html-to-penpot's `detectOcclusions`.
 *   - two non-board siblings that partially overlap (≥ 10% of the smaller
 *     one, > 2px each way) where neither contains the other (a container
 *     below is a background, that is fine) → `warning` when a text is
 *     involved, `info` otherwise. Top-level boards overlapping each other on
 *     the canvas → `warning`.
 *
 * Rotated shapes are skipped (their axis-aligned box over-approximates).
 */
import {
  boxOf,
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

const OPAQUE = 0.95;

function opaqueCover(s: Rec): boolean {
  const t = s['type'];
  if (t === 'image') return Number(s['opacity'] ?? 1) >= OPAQUE;
  if (t !== 'rect' && t !== 'frame') return false;
  if (Number(s['opacity'] ?? 1) < OPAQUE) return false;
  const fills = (s['fills'] as Rec[] | null | undefined) ?? [];
  return fills.some((f) => {
    if (f['fillImage']) return true;
    if (f['fillColor']) return Number(f['fillOpacity'] ?? 1) >= OPAQUE;
    const g = f['fillColorGradient'] as { stops?: Array<{ opacity?: number }> } | undefined;
    return !!g?.stops?.length && g.stops.every((st) => (st.opacity ?? 1) >= OPAQUE);
  });
}

function area(b: Box): number {
  return Math.max(0, b.width) * Math.max(0, b.height);
}

export function checkOverlap(ctx: LintContext): void {
  const parents = new Set<string>();
  for (const s of ctx.scope) {
    const p = ctx.parent(s);
    if (p) parents.add(String(p['id']));
  }
  for (const pid of parents) {
    const parent = ctx.objects[pid]!;
    if (!isRoot(parent) && !isBoard(parent)) continue;
    if (hasLayout(parent) || ctx.hidden(parent) || ctx.isArtwork(parent)) continue;
    const top = isRoot(parent);
    const kids = ctx
      .children(pid)
      .filter((c) => ctx.inScope.has(String(c['id'])) && !c['hidden'] && !isRotated(c))
      .map((c) => ({ s: c, b: boxOf(c) }))
      .filter((k): k is { s: Rec; b: Box } => !!k.b && k.b.width > 0.5 && k.b.height > 0.5);
    for (let i = 0; i < kids.length; i++) {
      const lo = kids[i]!;
      let covered = false;
      for (let j = i + 1; j < kids.length; j++) {
        const hi = kids[j]!;
        const inter = intersection(lo.b, hi.b);
        if (!inter) continue;
        if (contains(hi.b, lo.b)) {
          if (!covered && opaqueCover(hi.s)) {
            covered = true;
            ctx.report(
              'unintended-overlap',
              'warning',
              lo.s,
              `hidden under "${hi.s['name']}" (fully covered by an opaque layer above)`,
              { relatedId: String(hi.s['id']) as never },
            );
          }
          continue;
        }
        if (contains(lo.b, hi.b)) continue; // background below
        const boards = isBoard(lo.s) || isBoard(hi.s);
        if (boards && !(top && isBoard(lo.s) && isBoard(hi.s))) continue;
        const smaller = Math.min(area(lo.b), area(hi.b));
        if (inter.width <= 2 || inter.height <= 2) continue;
        if (!boards && area(inter) < smaller * 0.1) continue;
        const text = lo.s['type'] === 'text' || hi.s['type'] === 'text';
        ctx.report(
          'unintended-overlap',
          text || boards ? 'warning' : 'info',
          hi.s,
          `overlaps "${lo.s['name']}" by ${fmt(inter.width)}×${fmt(inter.height)}px`,
          { relatedId: String(lo.s['id']) as never },
        );
      }
    }
  }
}

/** Texts compared per top-level board at most (cost bound). */
const MAX_TEXTS = 3000;
const CELL = 128;

/**
 * Texts drawn over texts of other layers in the same top-level board (cards
 * side by side whose texts collide, a card spilling into its neighbour):
 * `warning`. Siblings are left to the rule above (a plain board) and to the
 * layout. Glyph boxes, a spatial grid per top-level board, at most 3000
 * texts per board.
 */
export function checkTextCollisions(ctx: LintContext): void {
  const groups = new Map<string, Array<{ s: Rec; b: Box }>>();
  for (const s of ctx.scope) {
    if (s['type'] !== 'text' || ctx.hidden(s) || isRotated(s)) continue;
    const anc = ctx.ancestors(s);
    if (anc.some((a) => isRotated(a) || ctx.isArtwork(a))) continue;
    const b = glyphBox(s) ?? boxOf(s);
    if (!b || b.width <= 2 || b.height <= 2) continue;
    // the top-level board (the ancestor right under the page root)
    const top = anc.length >= 2 ? anc[anc.length - 2]! : s;
    const k = String(top['id']);
    const list = groups.get(k) ?? [];
    if (list.length < MAX_TEXTS) list.push({ s, b });
    groups.set(k, list);
  }
  for (const list of groups.values()) {
    const grid = new Map<string, number[]>();
    list.forEach((t, i) => {
      for (let gx = Math.floor(t.b.x / CELL); gx <= Math.floor((t.b.x + t.b.width) / CELL); gx++)
        for (
          let gy = Math.floor(t.b.y / CELL);
          gy <= Math.floor((t.b.y + t.b.height) / CELL);
          gy++
        ) {
          const key = `${gx},${gy}`;
          grid.set(key, [...(grid.get(key) ?? []), i]);
        }
    });
    const seen = new Set<string>();
    for (const idx of grid.values()) {
      for (let a = 0; a < idx.length; a++)
        for (let c = a + 1; c < idx.length; c++) {
          const i = idx[a]!;
          const j = idx[c]!;
          const pair = `${i}|${j}`;
          if (seen.has(pair)) continue;
          seen.add(pair);
          const lo = list[i]!;
          const hi = list[j]!;
          // siblings: checkOverlap (a plain board), the layout (a layout board)
          if (ctx.parent(lo.s) === ctx.parent(hi.s)) continue;
          const inter = intersection(lo.b, hi.b);
          if (!inter || inter.width <= 2 || inter.height <= 2) continue;
          if (area(inter) < Math.min(area(lo.b), area(hi.b)) * 0.1) continue;
          ctx.report(
            'unintended-overlap',
            'warning',
            hi.s,
            `text overlaps text "${lo.s['name']}" by ${fmt(inter.width)}×${fmt(inter.height)}px`,
            {
              relatedId: String(lo.s['id']) as never,
              fix: 'give the boxes holding them room (sizes, gaps), or let the texts wrap',
            },
          );
        }
    }
  }
}
