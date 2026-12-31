/**
 * Shapes as path content, and the content / geometry of a `bool` shape.
 * Re-implements Penpot's `convert-to-path` (`types/path/shape_to_path.cljc`),
 * `calc-bool-content` and `update-geometry` (`types/path.cljc`): what the
 * backend computes for a bool on `reg-objects` (`process-change
 * :reg-objects`, `update-bool-shape`). Contents are rounded to float32 where
 * Penpot packs them (`PathData`), so the results agree with the stored file.
 */
import { around, identity, invert, multiply, applyToPoint } from '../matrix.ts';
import { makeSelrect, pointsCenter, pointsToSelrect, rectCenter, rectToPoints } from '../rect.ts';
import type { Matrix, Point, Points, Selrect } from '../types.ts';
import type { BoolType as BoolKind } from '../bool.ts';
import { boolContent, type BoolContentReport } from './bool-content.ts';
import { parsePathContent } from './parse.ts';
import { pathSelrect } from './bounds.ts';
import { toFloat32Content, transformPathContent } from './transform.ts';
import type { PathContentInput, PathSegment } from './types.ts';

/** What the conversion reads of a shape (a replica shape record fits). */
export interface PathSourceShape {
  id?: string;
  type?: string;
  x?: number | null;
  y?: number | null;
  width?: number | null;
  height?: number | null;
  r1?: number | null;
  r2?: number | null;
  r3?: number | null;
  r4?: number | null;
  selrect?: { x: number; y: number; width: number; height: number } | null;
  transform?: Matrix | null;
  transformInverse?: Matrix | null;
  flipX?: boolean | null;
  flipY?: boolean | null;
  content?: unknown;
  shapes?: readonly string[] | null;
  boolType?: string | null;
  hidden?: boolean | null;
}

export type ShapeLookup = (id: string) => PathSourceShape | undefined;

/** Penpot's `bezier-circle-c`. */
const C = 0.551915024494;

const P = (x: number, y: number): Point => ({ x, y });
const moveTo = (p: Point): PathSegment => ({ command: 'move-to', params: { x: p.x, y: p.y } });
const lineTo = (p: Point): PathSegment => ({ command: 'line-to', params: { x: p.x, y: p.y } });
const curveTo = (to: Point, h1: Point, h2: Point): PathSegment => ({
  command: 'curve-to',
  params: { x: to.x, y: to.y, c1x: h1.x, c1y: h1.y, c2x: h2.x, c2y: h2.y },
});

function circlePath(x: number, y: number, w: number, h: number): PathSegment[] {
  const mx = x + w / 2;
  const my = y + h / 2;
  const ex = x + w;
  const ey = y + h;
  const p1 = P(mx, y);
  const p2 = P(ex, my);
  const p3 = P(mx, ey);
  const p4 = P(x, my);
  const c1x = x + (w / 2) * (1 - C);
  const c2x = x + (w / 2) * (1 + C);
  const c1y = y + (h / 2) * (1 - C);
  const c2y = y + (h / 2) * (1 + C);
  return [
    moveTo(p1),
    curveTo(p2, P(c2x, p1.y), P(p2.x, c1y)),
    curveTo(p3, P(p2.x, c2y), P(c2x, p3.y)),
    curveTo(p4, P(c1x, p3.y), P(p4.x, c2y)),
    curveTo(p1, P(p4.x, c1y), P(c1x, p1.y)),
  ];
}

type Corner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';

function cornerArc(from: Point, to: Point, corner: Corner, r: number): PathSegment {
  const x =
    corner === 'top-left'
      ? from.x
      : corner === 'top-right'
        ? from.x - r
        : corner === 'bottom-right'
          ? to.x - r
          : to.x;
  const y =
    corner === 'top-left'
      ? from.y - r
      : corner === 'top-right'
        ? from.y
        : corner === 'bottom-right'
          ? to.y - 2 * r
          : to.y - r;
  const w = r * 2;
  const h = r * 2;
  const c1x = x + (w / 2) * (1 - C);
  const c2x = x + (w / 2) * (1 + C);
  const c1y = y + (h / 2) * (1 - C);
  const c2y = y + (h / 2) * (1 + C);
  const h1 =
    corner === 'top-left'
      ? P(from.x, c1y)
      : corner === 'top-right'
        ? P(c2x, from.y)
        : corner === 'bottom-right'
          ? P(from.x, c2y)
          : P(c1x, from.y);
  const h2 =
    corner === 'top-left'
      ? P(c1x, to.y)
      : corner === 'top-right'
        ? P(to.x, c1y)
        : corner === 'bottom-right'
          ? P(c2x, to.y)
          : P(to.x, c2y);
  return curveTo(to, h1, h2);
}

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function roundedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r1: number,
  r2: number,
  r3: number,
  r4: number,
  before221: boolean,
): PathSegment[] {
  const p1 = P(x, y + r1);
  const p2 = P(x + r1, y);
  const p3 = P(w + x - r2, y);
  const p4 = P(w + x, y + r2);
  const p5 = P(w + x, h + y - r3);
  const p6 = P(w + x - r3, h + y);
  const p7 = P(x + r4, h + y);
  const p8 = P(x, h + y - r4);
  const out: PathSegment[] = [moveTo(p1)];
  if (!same(p1, p2)) out.push(cornerArc(p1, p2, 'top-left', r1));
  out.push(lineTo(p3));
  if (!same(p3, p4)) out.push(cornerArc(p3, p4, 'top-right', r2));
  out.push(lineTo(p5));
  if (!same(p5, p6)) out.push(cornerArc(p5, p6, 'bottom-right', r3));
  out.push(lineTo(p7));
  if (!same(p7, p8)) out.push(cornerArc(p7, p8, 'bottom-left', r4));
  // closed, so a stroke joins at the first corner too
  out.push(before221 ? lineTo(p1) : { command: 'close-path' });
  return out;
}

const zeroDiv = (a: number, b: number) => (Math.abs(b) < 1e-4 ? Infinity : a / b);

/** `fix-radius`: corners never overlap (CSS corner-overlap rule). */
function fixRadius4(w: number, h: number, r: [number, number, number, number]) {
  const [r1, r2, r3, r4] = r;
  const f = Math.min(
    1,
    zeroDiv(w, r1 + r2),
    zeroDiv(h, r2 + r3),
    zeroDiv(w, r3 + r4),
    zeroDiv(h, r4 + r1),
  );
  return f < 1 ? r.map((v) => v * f) : r;
}

function rectPath(s: PathSourceShape, before221: boolean): PathSegment[] {
  const x = s.x ?? 0;
  const y = s.y ?? 0;
  const w = s.width ?? 0;
  const h = s.height ?? 0;
  const r = [s.r1, s.r2, s.r3, s.r4];
  if (r[0] === r[1] && r[1] === r[2] && r[2] === r[3]) {
    const r1 = r[0];
    let rr = 0;
    if (r1 != null && Math.abs(r1) >= 1e-4) {
      const f = Math.min(1, zeroDiv(w, 2 * r1), zeroDiv(h, 2 * r1));
      rr = f < 1 ? r1 * f : r1;
    }
    return roundedRectPath(x, y, w, h, rr, rr, rr, rr, before221);
  }
  const rs = r.every((v) => v != null)
    ? fixRadius4(w, h, r as [number, number, number, number])
    : r.map((v) => v ?? 0);
  return roundedRectPath(x, y, w, h, rs[0]!, rs[1]!, rs[2]!, rs[3]!, before221);
}

/** `m` with the shape's flips applied. */
function flipped(s: PathSourceShape, m: Matrix): Matrix {
  let out = m;
  if (s.flipX) out = multiply(out, { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  if (s.flipY) out = multiply(out, { a: 1, b: 0, c: 0, d: -1, e: 0, f: 0 });
  return out;
}

const shapeTransform = (s: PathSourceShape): Matrix => flipped(s, s.transform ?? identity());

function center(s: PathSourceShape): Point {
  return rectCenter(
    s.selrect ?? { x: s.x ?? 0, y: s.y ?? 0, width: s.width ?? 0, height: s.height ?? 0 },
  );
}

/**
 * A shape's outline as path content (`convert-to-path`): rects (radius
 * included), circles, images and texts (their box) in page coordinates;
 * paths as stored; groups and boards as the concatenation of their
 * children's; bools recomputed from their children. `null` for what is no
 * path (`svg-raw`). `before221`: as Penpot < 2.21, which left a rect's
 * outline open.
 */
export function shapePathContent(
  s: PathSourceShape,
  lookup: ShapeLookup,
  report?: BoolContentReport,
  before221 = false,
): PathSegment[] | null {
  switch (s.type) {
    case 'path':
      return toFloat32Content(parsePathContent(s.content as PathContentInput));
    case 'group':
    case 'frame':
      return (s.shapes ?? []).flatMap((id) => {
        const k = lookup(id);
        return (k && shapePathContent(k, lookup, report, before221)) ?? [];
      });
    case 'bool':
      return toFloat32Content(
        boolContent(
          boolKindOf(s),
          (s.shapes ?? [])
            .map(lookup)
            .filter((k): k is PathSourceShape => !!k)
            .map((k) => shapePathContent(k, lookup, report, before221))
            .filter((c): c is PathSegment[] => c !== null),
          report,
        ),
      );
    case 'rect':
    case 'circle':
    case 'image':
    case 'text': {
      const base = toFloat32Content(
        s.type === 'circle'
          ? circlePath(s.x ?? 0, s.y ?? 0, s.width ?? 0, s.height ?? 0)
          : rectPath(s, before221),
      );
      return toFloat32Content(transformPathContent(base, around(shapeTransform(s), center(s))));
    }
    default:
      return null;
  }
}

function boolKindOf(s: PathSourceShape): BoolKind {
  const t = s.boolType;
  return t === 'difference' || t === 'intersection' || t === 'exclude' ? t : 'union';
}

/**
 * `calc-bool-content`: the bool of the visible children that are not
 * `svg-raw`, bottom first. Float32, as stored. `before221`: {@link shapePathContent}.
 */
export function boolShapeContent(
  bool: PathSourceShape,
  lookup: ShapeLookup,
  report?: BoolContentReport,
  before221 = false,
): PathSegment[] {
  const contents: PathSegment[][] = [];
  for (const id of bool.shapes ?? []) {
    const k = lookup(id);
    if (!k || k.hidden === true || k.type === 'svg-raw') continue;
    const c = shapePathContent(k, lookup, report, before221);
    if (c) contents.push(c);
  }
  return toFloat32Content(boolContent(boolKindOf(bool), contents, report));
}

export interface PathShapeGeometry {
  selrect: Selrect;
  points: Points;
}

/**
 * `update-geometry`: selrect and points of a path-like shape from its
 * content, keeping its transform (rotation) around its current centre. Empty
 * content (a boolean whose shapes do not meet) keeps that centre too;
 * `before221`: it goes to the page's origin, as Penpot < 2.21 stores it.
 */
export function pathShapeGeometry(
  s: PathSourceShape,
  content: readonly PathSegment[],
  before221 = false,
): PathShapeGeometry {
  const transform = shapeTransform(s);
  const inverse = multiply(
    flipped(s, identity()),
    s.transformInverse ?? invert(s.transform ?? identity()) ?? identity(),
  );
  const c = rectCenter(s.selrect ?? pathSelrect(content));
  const base = transformPathContent(content, around(inverse, c));
  const tIn = around(transform, c);
  const box =
    base.length || before221
      ? pathSelrect(base)
      : makeSelrect(c.x - 0.005, c.y - 0.005, 0.01, 0.01);
  const points = rectToPoints(box).map((p) => applyToPoint(tIn, p)) as Points;
  const pc = pointsCenter(points);
  const back = around(inverse, pc);
  const selrect =
    pointsToSelrect(points.map((p) => applyToPoint(back, p))) ?? makeSelrect(0, 0, 0.01, 0.01);
  return { selrect, points };
}
