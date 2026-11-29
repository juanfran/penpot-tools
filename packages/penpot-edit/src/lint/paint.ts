/**
 * Which paints of a layer can show at all, shared by the lint checks that
 * report paints (`untokenized-value`, and through its value sites
 * `link-matching`) so none of them reports a colour nobody can see:
 *
 *   - a fill of a shape without area: a path / bool whose every subpath is a
 *     straight line (SVG paths default to a black fill: a grid line
 *     `<path d="M0 10H100" stroke="…"/>` carries one), a rect / circle / board
 *     with no width or height;
 *   - a stroke no side of which has a width;
 *   - any paint with opacity 0 (fill / stroke opacity, `solid` in
 *     `untokenized.ts`), or of a layer hidden or at opacity 0 itself or
 *     through an ancestor (`LintContext.invisible`).
 */
import { parsePathContent, type PathSegment } from '@penpot-tools/penpot-geom';
import { boxOf, type Rec } from './context.ts';

const EPS = 0.01;

const STROKE_SIDES = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];

/** A subpath whose points (control points included) lie on one line encloses nothing. */
function flat(points: ReadonlyArray<{ x: number; y: number }>): boolean {
  if (points.length < 3) return true;
  const a = points[0]!;
  // the farthest point from `a` gives the most stable direction
  let b = a;
  let far = 0;
  for (const p of points) {
    const d = Math.hypot(p.x - a.x, p.y - a.y);
    if (d > far) [far, b] = [d, p];
  }
  if (far < EPS) return true;
  return points.every(
    (p) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / far < EPS,
  );
}

/** Every subpath of the content is a straight line (or a point): a fill paints nothing. */
export function pathHasNoArea(content: unknown): boolean {
  let segs: PathSegment[];
  try {
    segs = parsePathContent(content as never);
  } catch {
    return false;
  }
  if (!segs.length) return false;
  const subpaths: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  for (const s of segs) {
    if (s.command === 'move-to') {
      if (cur.length) subpaths.push(cur);
      cur = [s.params];
    } else if (s.command === 'line-to') cur.push(s.params);
    else if (s.command === 'curve-to') {
      const p = s.params;
      cur.push({ x: p.c1x, y: p.c1y }, { x: p.c2x, y: p.c2y }, { x: p.x, y: p.y });
    }
  }
  if (cur.length) subpaths.push(cur);
  return subpaths.every(flat);
}

/** The shape has an area a fill can paint. Texts are not asked (their fills are the glyphs). */
export function fillCanRender(s: Rec): boolean {
  const t = s['type'];
  if (t === 'path' || t === 'bool') {
    const content = s['content'];
    // a bool's content is computed by the backend; without it, trust the box
    if (content !== undefined && content !== null && pathHasNoArea(content)) return false;
  }
  if (t === 'text' || t === 'group') return true;
  const box = boxOf(s);
  return !box || (box.width > EPS && box.height > EPS);
}

/** Width of each side a stroke draws (a missing side draws `strokeWidth`). */
export function strokeSideWidths(stroke: Rec): Record<string, number> {
  const base = Number(stroke['strokeWidth'] ?? 0);
  return Object.fromEntries(
    STROKE_SIDES.map((k) => [k, typeof stroke[k] === 'number' ? Number(stroke[k]) : base]),
  );
}

/** Some side of the stroke has a width. */
export function strokeDrawn(stroke: Rec): boolean {
  return Object.values(strokeSideWidths(stroke)).some((w) => w > 0);
}
