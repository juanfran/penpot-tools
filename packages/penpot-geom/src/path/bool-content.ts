/**
 * Boolean path content: the path a `bool` shape draws, from the paths of its
 * children. Re-implements (reads as a spec, no code copied) Penpot's
 * `calculate-content` (`common/src/app/common/types/path/bool.cljc`) with the
 * helpers it uses (`path/helpers.cljc`, `path/subpath.cljc`): the algorithm
 * the backend runs on `reg-objects` and the editor runs without the WASM
 * renderer. The editor with WASM computes its own (`render-wasm`
 * `math/bools.rs`) and renders bools from the children anyway, so what is
 * stored is this one whenever penpot-tools writes.
 *
 * Every step keeps Penpot's thresholds (`almost-zero?` 1e-4, rects at least
 * 0.01 wide, 0.1 px node matching), so the result matches the backend's to
 * float32 precision; `remove-duplicated-segments`'s `sorted-set-by` (a
 * tolerant, non-transitive comparator) is a red-black tree built like
 * Clojure's, so near-duplicates are found or missed as there.
 */
import type { BoolType } from '../bool.ts';
import type { Point } from '../types.ts';
import type { PathSegment } from './types.ts';

type BoolKind = BoolType;

type Cmd = 'move-to' | 'line-to' | 'curve-to' | 'close-path';

interface Params {
  x?: number;
  y?: number;
  c1x?: number;
  c1y?: number;
  c2x?: number;
  c2y?: number;
}

/** A segment while the algorithm runs: Penpot's map with its optional `:prev` point. */
interface Seg {
  command: Cmd;
  params: Params;
  /** `undefined` = no `:prev` key; `null` = the key holding nil. */
  prev?: Point | null;
}

type Line = [Point, Point];
/** `[start end h1 h2]`, Penpot's bezier order. */
type Bezier = [Point, Point, Point, Point];

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// math / geom helpers (common/math.cljc, geom/point.cljc, geom/rect.cljc)
// ---------------------------------------------------------------------------

const almostZero = (n: number) => Math.abs(n) < 1e-4;
const s = (a: number, b: number) => almostZero(a - b);
const close = (a: number, b: number) => Math.abs(a - b) <= 0.001;
const pt = (x: number, y: number): Point => ({ x, y });
const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const lerp = (v0: number, v1: number, t: number) => (1 - t) * v0 + t * v1;
const lerpP = (a: Point, b: Point, t: number) => pt(lerp(a.x, b.x, t), lerp(a.y, b.y, t));
const DEG = 180 / Math.PI;
/** `mth/precision` on the JVM: `Math/round` of a float. */
const precision = (v: number, n: number) => {
  const d = 10 ** n;
  return Math.round(Math.fround(v * d)) / d;
};
const cubicroot = (v: number) => (v > 0 ? v ** (1 / 3) : -((-v) ** (1 / 3)));

/** `grc/make-rect` (sizes clamped to 0.01). */
function makeRect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, width: Math.max(w, 0.01), height: Math.max(h, 0.01) };
}

function pointsToRect(points: readonly Point[]): Rect | null {
  if (points.length === 0) return null;
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  for (const p of points) {
    minx = Math.min(minx, p.x);
    miny = Math.min(miny, p.y);
    maxx = Math.max(maxx, p.x);
    maxy = Math.max(maxy, p.y);
  }
  if (![minx, miny, maxx, maxy].every(Number.isFinite)) return null;
  return makeRect(minx, miny, maxx - minx, maxy - miny);
}

function overlapsRects(a: Rect, b: Rect): boolean {
  const x2a = a.x + a.width;
  const y2a = a.y + a.height;
  const x2b = b.x + b.width;
  const y2b = b.y + b.height;
  return (
    (x2a > b.x || s(x2a, b.x)) &&
    (x2b >= a.x || s(x2b, a.x)) &&
    (b.y <= y2a || s(b.y, y2a)) &&
    (a.y <= y2b || s(a.y, y2b))
  );
}

function containsPoint(r: Rect, p: Point): boolean {
  const x2 = r.x + r.width;
  const y2 = r.y + r.height;
  return (
    (p.x > r.x || s(p.x, r.x)) &&
    (p.x < x2 || s(p.x, x2)) &&
    (p.y > r.y || s(p.y, r.y)) &&
    (p.y < y2 || s(p.y, y2))
  );
}

// ---------------------------------------------------------------------------
// path helpers (types/path/helpers.cljc)
// ---------------------------------------------------------------------------

function segPoint(seg: Seg | undefined, coord: 'x' | 'c1' | 'c2' = 'x'): Point | null {
  if (!seg) return null;
  const p = seg.params;
  if (!p || Object.keys(p).length === 0) return null;
  if (coord === 'c1') return pt(p.c1x!, p.c1y!);
  if (coord === 'c2') return pt(p.c2x!, p.c2y!);
  return pt(p.x!, p.y!);
}

const makeMoveTo = (p: Point): Seg => ({ command: 'move-to', params: { x: p.x, y: p.y } });
const makeLineTo = (p: Point): Seg => ({ command: 'line-to', params: { x: p.x, y: p.y } });
const makeCurveTo = (to: Point, h1: Point, h2: Point): Seg => ({
  command: 'curve-to',
  params: { x: to.x, y: to.y, c1x: h1.x, c1y: h1.y, c2x: h2.x, c2y: h2.y },
});

const toLine = (seg: Seg): Line => [seg.prev as Point, segPoint(seg)!];
const toBezier = (seg: Seg): Bezier => [
  seg.prev as Point,
  segPoint(seg)!,
  pt(seg.params.c1x!, seg.params.c1y!),
  pt(seg.params.c2x!, seg.params.c2y!),
];

function lineValues([from, to]: Line, t: number): Point {
  return pt(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
}

function lineWindup(l: Line, t: number): number {
  const p = lineValues(l, t);
  const cy = p.y;
  const ay = l[1].y;
  const by = l[0].y;
  if (cy - ay > 0 && !s(cy, ay)) return 1;
  if (cy - ay < 0 && !s(cy, ay)) return -1;
  if (cy - by < 0) return 1;
  if (cy - by > 0) return -1;
  return 0;
}

function curveValues([start, end, h1, h2]: Bezier, t: number): Point {
  const t2 = t * t;
  const t3 = t2 * t;
  const sv = -t3 + 3 * t2 + -3 * t + 1;
  const h1v = 3 * t3 + -6 * t2 + 3 * t;
  const h2v = -3 * t3 + 3 * t2;
  const ev = t3;
  return pt(
    start.x * sv + h1.x * h1v + h2.x * h2v + end.x * ev,
    start.y * sv + h1.y * h1v + h2.y * h2v + end.y * ev,
  );
}

/** `solve-roots*`: a·t² + b·t + c (+ d·t³). */
function solveRoots(a: number, b: number, c: number, d = 0): number[] {
  const sqrtB24ac = Math.sqrt(b * b - 4 * a * c);
  if (almostZero(d) && almostZero(a) && almostZero(b)) return [];
  if (almostZero(d) && almostZero(a)) return [-c / b];
  if (almostZero(d)) return [(-b + sqrtB24ac) / (2 * a), (-b - sqrtB24ac) / (2 * a)];
  a = a / d;
  b = b / d;
  c = c / d;
  const p = (3 * b - a * a) / 3;
  const q = (2 * a * a * a + -9 * a * b + 27 * c) / 27;
  const p3 = p / 3;
  const q2 = q / 2;
  const discriminant = q2 * q2 + p3 * p3 * p3;
  if (discriminant < 0) {
    const mp3 = -p / 3;
    const r = Math.sqrt(mp3 * mp3 * mp3);
    const t = -q / (2 * r);
    const cosphi = t < -1 ? -1 : t > 1 ? 1 : t;
    const phi = Math.acos(cosphi);
    const t1 = 2 * cubicroot(r);
    return [
      t1 * Math.cos(phi / 3) - a / 3,
      t1 * Math.cos((phi + 2 * Math.PI) / 3) - a / 3,
      t1 * Math.cos((phi + 4 * Math.PI) / 3) - a / 3,
    ];
  }
  if (almostZero(discriminant)) {
    const u1 = q2 < 0 ? cubicroot(-q2) : -cubicroot(q2);
    return [2 * u1 - a / 3, -u1 - a / 3];
  }
  const sd = Math.sqrt(discriminant);
  const u1 = cubicroot(sd - q2);
  const v1 = cubicroot(sd + q2);
  return [u1 - v1 - a / 3];
}

function curveExtremities([start, end, h1, h2]: Bezier): number[] {
  const out: number[] = [];
  for (const [c0, c1, c2, c3] of [
    [start.x, h1.x, h2.x, end.x],
    [start.y, h1.y, h2.y, end.y],
  ] as const) {
    const a = -3 * c0 + 9 * c1 + -9 * c2 + 3 * c3;
    const b = 6 * c0 + -12 * c1 + 6 * c2;
    const c = 3 * c1 + -3 * c0;
    out.push(...solveRoots(a, b, c));
  }
  return out.filter((t) => t > 0.01 && t < 0.99);
}

function commandSelrect(seg: Seg): Rect | null {
  const prev = seg.prev as Point;
  switch (seg.command) {
    case 'move-to':
      return pointsToRect([segPoint(seg)!]);
    case 'line-to':
      return pointsToRect([prev, segPoint(seg)!]);
    case 'curve-to': {
      const curve: Bezier = [prev, segPoint(seg)!, segPoint(seg, 'c1')!, segPoint(seg, 'c2')!];
      return pointsToRect([
        prev,
        segPoint(seg)!,
        ...curveExtremities(curve).map((t) => curveValues(curve, t)),
      ]);
    }
    default:
      return null;
  }
}

function curveTangent([start, end, h1, h2]: Bezier, t: number): Point {
  const t2 = t * t;
  const solve = (c0: number, c1: number, c2: number, c3: number) =>
    c0 * (-3 * t2 + 6 * t - 3) +
    c1 * (9 * t2 + -12 * t + 3) +
    c2 * (-9 * t2 + 6 * t) +
    c3 * (3 * t2);
  const x = solve(start.x, h1.x, h2.x, end.x);
  const y = solve(start.y, h1.y, h2.y, end.y);
  const d = Math.hypot(x, y);
  return almostZero(d) ? pt(0, 0) : pt(x / d, y / d);
}

function curveWindup(curve: Bezier, t: number): number {
  const tg = curveTangent(curve, t);
  if (tg.y > 0) return -1;
  if (tg.y < 0) return 1;
  return 0;
}

function curveSplit([start, end, h1, h2]: Bezier, t: number): [Bezier, Bezier] {
  const p1 = lerpP(start, h1, t);
  const p2 = lerpP(h1, h2, t);
  const p3 = lerpP(h2, end, t);
  const p4 = lerpP(p1, p2, t);
  const p5 = lerpP(p2, p3, t);
  const sp = lerpP(p4, p5, t);
  return [
    [start, sp, p1, p4],
    [sp, end, p5, p3],
  ];
}

function subcurveRange(curve: Bezier, t1: number, t2: number): Bezier {
  if (!(t1 < t2)) [t1, t2] = [t2, t1];
  const t2p = (t2 - t1) / (1 - t1);
  const [, rest] = curveSplit(curve, t1);
  return curveSplit(rest, t2p)[0];
}

/** Numeric sorted set (Clojure `sorted-set` of numbers). */
function sortedSet(values: number[]): number[] {
  return [...new Set(values.map((v) => (Object.is(v, -0) ? 0 : v)))].sort((a, b) => a - b);
}

function splitLineToRanges(from: Point, seg: Seg, values: number[]): Seg[] {
  const vals = values.filter((v) => v > 0 && v < 1);
  if (vals.length === 0) return [seg];
  const to = segPoint(seg)!;
  return sortedSet([...vals, 1]).map((v) => makeLineTo(lerpP(from, to, v)));
}

function splitCurveToRanges(from: Point, seg: Seg, values: number[]): Seg[] {
  const vals = values.filter((v) => v > 0 && v < 1);
  if (vals.length === 0) return [seg];
  const to = segPoint(seg)!;
  const h1 = pt(seg.params.c1x!, seg.params.c1y!);
  const h2 = pt(seg.params.c2x!, seg.params.c2y!);
  const set = sortedSet([...vals, 0, 1]);
  const out: Seg[] = [];
  for (let i = 1; i < set.length; i++) {
    const [, end, h1p, h2p] = subcurveRange([from, to, h1, h2], set[i - 1]!, set[i]!);
    out.push(makeCurveTo(end, h1p, h2p));
  }
  return out;
}

function lineTval([p1, p2]: Line, p: Point): number {
  if (s(p1.x, p2.x) && s(p1.y, p2.y)) return Infinity;
  if (s(p1.x, p2.x)) return (p.y - p1.y) / (p2.y - p1.y);
  return (p.x - p1.x) / (p2.x - p1.x);
}

function curveRangeRect(curve: Bezier, from: number, to: number): Rect {
  const sub = subcurveRange(curve, from, to);
  const extremes = curveExtremities(sub).map((t) => curveValues(sub, t));
  return pointsToRect([sub[0], sub[1], ...extremes])!;
}

function lineHasPoint(p: Point, [from, to]: Line): boolean {
  const m = s(from.x, to.x) ? null : (to.y - from.y) / (to.x - from.x);
  const vy = m === null ? null : m * p.x + -m * from.x + from.y;
  return (s(from.x, to.x) && s(p.x, from.x)) || (vy !== null && s(p.y, vy));
}

function segmentHasPoint(p: Point, line: Line): boolean {
  if (!lineHasPoint(p, line)) return false;
  const t = lineTval(line, p);
  return (t > 0 || s(t, 0)) && (t < 1 || s(t, 1));
}

function curveHasPoint(p: Point, curve: Bezier): boolean {
  const check = (from: number, to: number): boolean => {
    const r = curveRangeRect(curve, from, to);
    if (!containsPoint(r, p)) return false;
    if (s(from, to)) return dist(curveValues(curve, from), p) < 0.1;
    const half = from + (to - from) / 2.0;
    return check(from, half) || check(half, to);
  };
  return check(0, 1);
}

function curveRoots([start, end, h1, h2]: Bezier, coord: 'x' | 'y'): number[] {
  const pa = start[coord];
  const pb = h1[coord];
  const pc = h2[coord];
  const pd = end[coord];
  const a = 3 * pa + -6 * pb + 3 * pc;
  const b = -3 * pa + 3 * pb;
  const c = pa;
  const d = -pa + 3 * pb + -3 * pc + pd;
  return solveRoots(a, b, c, d).filter((t) => t >= 0 && t <= 1);
}

function lineLineCrossing(l1: Line, l2: Line): [number, number] | null {
  const [{ x: x1, y: y1 }, { x: x2, y: y2 }] = l1;
  const [{ x: x3, y: y3 }, { x: x4, y: y4 }] = l2;
  const nx = (x3 - x4) * (x1 * y2 - y1 * x2) - (x1 - x2) * (x3 * y4 - y3 * x4);
  const ny = (y3 - y4) * (x1 * y2 - y1 * x2) - (y1 - y2) * (x3 * y4 - y3 * x4);
  const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (!almostZero(d)) {
    const cross = pt(nx / d, ny / d);
    return [lineTval(l1, cross), lineTval(l2, cross)];
  }
  if (lineHasPoint(l2[0], l1)) return [lineTval(l1, l2[0]), 0];
  if (lineHasPoint(l2[1], l1)) return [lineTval(l1, l2[1]), 1];
  if (lineHasPoint(l1[1], l2)) return [1, lineTval(l2, l1[1])];
  if (lineHasPoint(l1[0], l2)) return [0, lineTval(l2, l1[0])];
  return null;
}

const inUnit = (t: number) => (t > 0 || s(t, 0)) && (t < 1 || s(t, 1));

function lineLineIntersect(l1: Line, l2: Line): [number[], number[]] | null {
  const r = lineLineCrossing(l1, l2);
  if (!r) return null;
  const [t1, t2] = r;
  return inUnit(t1) && inUnit(t2) ? [[t1], [t2]] : null;
}

function lineCurveCrossing([from1, to1]: Line, [from2, to2, h12, h22]: Bezier): number[] {
  const theta = Math.atan2(to1.y - from1.y, to1.x - from1.x) * DEG;
  // (-> (gmt/matrix) (gmt/rotate (- theta)) (gmt/translate (gpt/negate from1)))
  const r = (-theta * Math.PI) / 180;
  const c = Math.cos(r);
  const sn = Math.sin(r);
  // R · T(-from): a=c b=sn c=-sn d=c, e = c·(-fx) + (-sn)·(-fy), f = sn·(-fx) + c·(-fy)
  const e = c * -from1.x + -sn * -from1.y;
  const f = sn * -from1.x + c * -from1.y;
  const tr = (p: Point) => pt(p.x * c + p.y * -sn + e, p.x * sn + p.y * c + f);
  return curveRoots([tr(from2), tr(to2), tr(h12), tr(h22)], 'y');
}

function lineCurveIntersect(l1: Line, c2: Bezier): [number[], number[]] {
  const curveTs = lineCurveCrossing(l1, c2).filter((ct) => {
    const t = almostZero(ct) ? 0 : ct;
    const lineT = lineTval(l1, curveValues(c2, t));
    return t >= 0 && t <= 1 && lineT >= 0 && lineT <= 1;
  });
  const lineTs = curveTs.map((t) => lineTval(l1, curveValues(c2, t)));
  return [lineTs, curveTs];
}

function rayLineIntersect(p: Point, [a0, b0]: Line): Array<[Point, number]> {
  const ray: Line = [p, pt(p.x + 1, p.y)];
  // a ray through a vertex fails: move the vertex a bit (insideness only)
  const a = s(a0.y, p.y) ? pt(a0.x, a0.y + 10) : a0;
  const b = s(b0.y, p.y) ? pt(b0.x, b0.y + 10) : b0;
  const r = lineLineCrossing(ray, [a, b]);
  if (!r) return [];
  const [rayT, lineT] = r;
  if (rayT > 0 && inUnit(lineT))
    return [[lineValues([a0, b0], lineT), lineWindup([a0, b0], lineT)]];
  return [];
}

function rayCurveIntersect(ray: Line, curve: Bezier): Array<[Point, number]> {
  return lineCurveCrossing(ray, curve)
    .filter((t) => {
      const v = curveValues(curve, t);
      const tg = curveTangent(curve, t);
      const angle = Math.atan2(tg.y, tg.x) * DEG;
      const rayT = lineTval(ray, v);
      return rayT > 0 && Math.abs(angle - 180) > 0.01 && Math.abs(angle - 0) > 0.01;
    })
    .map((t) => [curveValues(curve, t), curveWindup(curve, t)]);
}

function curveCurveIntersect(c1: Bezier, c2: Bezier): [number[], number[]] {
  interface Hit {
    p1: Point;
    p2: Point;
    d: number;
    t1: number;
    t2: number;
  }
  const check = (f1: number, to1: number, f2: number, to2: number): Hit[] => {
    const r1 = curveRangeRect(c1, f1, to1);
    const r2 = curveRangeRect(c2, f2, to2);
    if (!overlapsRects(r1, r2)) return [];
    const p1 = curveValues(c1, f1);
    const p2 = curveValues(c2, f2);
    if (dist(p1, p2) < 0.1)
      return [{ p1, p2, d: dist(p1, p2), t1: precision(f1, 4), t2: precision(f2, 4) }];
    const h1 = f1 + (to1 - f1) / 2;
    const h2 = f2 + (to2 - f2) / 2;
    return [
      ...check(f1, h1, f2, h2),
      ...check(f1, h1, h2, to2),
      ...check(h1, to1, f2, h2),
      ...check(h1, to1, h2, to2),
    ];
  };
  // `sort-by` is stable
  let pending = check(0, 1, 0, 1)
    .map((h, i) => ({ h, i }))
    .sort((a, b) => a.h.d - b.h.d || a.i - b.i)
    .map((x) => x.h);
  const ts1: number[] = [];
  const ts2: number[] = [];
  while (pending.length) {
    const cur = pending[0]!;
    pending = pending.slice(1).filter((o) => dist(o.p1, cur.p1) >= 2 && dist(o.p2, cur.p2) >= 2);
    ts1.push(cur.t1);
    ts2.push(cur.t2);
  }
  return [ts1, ts2];
}

interface GeomData {
  command: 'line-to' | 'curve-to';
  geom: Line | Bezier;
  selrect: Rect;
}

function rayOverlaps(p: Point, g: GeomData): boolean {
  const y1 = g.selrect.y;
  const y2 = g.selrect.y + g.selrect.height;
  return (p.y > y1 || almostZero(p.y - y1)) && (p.y < y2 || almostZero(p.y - y2));
}

function isPointInGeomData(p: Point, geom: GeomData[]): boolean {
  const ray: Line = [p, pt(p.x + 1, p.y)];
  let sum = 0;
  for (const g of geom) {
    if (!rayOverlaps(p, g)) continue;
    const hits =
      g.command === 'line-to'
        ? rayLineIntersect(p, g.geom as Line)
        : rayCurveIntersect(ray, g.geom as Bezier);
    for (const [, w] of hits) sum += w;
  }
  return sum !== 0;
}

function isPointInBorder(p: Point, content: readonly Seg[]): boolean {
  return content.some((seg) => {
    if (seg.command === 'line-to') return segmentHasPoint(p, toLine(seg));
    if (seg.command === 'curve-to') return curveHasPoint(p, toBezier(seg));
    return false;
  });
}

// ---------------------------------------------------------------------------
// subpaths (types/path/subpath.cljc)
// ---------------------------------------------------------------------------

interface Subpath {
  from: Point;
  to: Point;
  data: Seg[];
}

const ptEq = (a: Point, b: Point) => dist(a, b) < 0.1;

function makeSubpath(cmd: Seg): Subpath {
  const p = segPoint(cmd)!;
  return { from: p, to: p, data: [cmd] };
}

function addSubpathCommand(sp: Subpath, cmd: Seg): Subpath {
  const isClose = cmd.command === 'close-path';
  if (isClose && ptEq(sp.from, sp.to)) return sp;
  const c = isClose ? makeLineTo(sp.from) : cmd;
  return { from: sp.from, to: segPoint(c)!, data: [...sp.data, c] };
}

function reverseCommand(cmd: Seg, prev: Seg): Seg {
  // keeps every other key of the command (its stale `:prev` too)
  const params: Params = { ...cmd.params, x: prev.params.x, y: prev.params.y };
  if (cmd.command === 'curve-to') {
    params.c1x = cmd.params.c2x;
    params.c1y = cmd.params.c2y;
    params.c2x = cmd.params.c1x;
    params.c2y = cmd.params.c1y;
  }
  return { ...cmd, params };
}

function reverseSubpath(sp: Subpath): Subpath {
  const data: Seg[] = [makeMoveTo(sp.to)];
  for (let i = sp.data.length - 1; i >= 1; i--)
    data.push(reverseCommand(sp.data[i]!, sp.data[i - 1]!));
  return { from: sp.to, to: sp.from, data };
}

function getSubpaths(content: readonly Seg[]): Subpath[] {
  const out: Subpath[] = [];
  for (const cur of content) {
    if (cur.command === 'move-to') out.push(makeSubpath(cur));
    else if (out.length) out[out.length - 1] = addSubpathCommand(out[out.length - 1]!, cur);
  }
  return out;
}

function subpathsJoin(a: Subpath, b: Subpath): Subpath {
  return { from: a.from, to: b.to, data: [...a.data, ...b.data.slice(1)] };
}

function mergePaths(candidate: Subpath, subpaths: Subpath[]): [Subpath, Subpath[]] {
  let cand = candidate;
  const rest: Subpath[] = [];
  for (const cur of subpaths) {
    if (ptEq(cur.to, cur.from)) rest.push(cur);
    else if (ptEq(cand.to, cur.from)) cand = subpathsJoin(cand, cur);
    else if (ptEq(cand.from, cur.to)) cand = subpathsJoin(cur, cand);
    else if (ptEq(cand.to, cur.to)) cand = subpathsJoin(cand, reverseSubpath(cur));
    else if (ptEq(cand.from, cur.from)) cand = subpathsJoin(reverseSubpath(cur), cand);
    else rest.push(cur);
  }
  return [cand, rest];
}

const isClosed = (sp: Subpath) => ptEq(sp.from, sp.to);

function closeSubpaths(content: readonly Seg[]): Seg[] {
  let pending = getSubpaths(content);
  const result: Subpath[] = [];
  let current = pending.shift();
  while (current) {
    const [next, rest] = isClosed(current) ? [current, pending] : mergePaths(current, pending);
    if (next === current) {
      result.push(next);
      current = rest.shift();
      pending = rest;
    } else {
      current = next;
      pending = rest;
    }
  }
  return result.flatMap((sp) => sp.data);
}

function reverseContent(content: readonly Seg[]): Seg[] {
  return getSubpaths(content)
    .map(reverseSubpath)
    .reverse()
    .flatMap((sp) => sp.data);
}

function clockwise(content: readonly Seg[]): boolean {
  const data = getSubpaths(content)[0]?.data ?? [];
  let area = 0;
  let first: Point | null = null;
  for (let i = 0; i < data.length; i++) {
    const p = segPoint(data[i])!;
    if (!first) first = p;
    const q = i === data.length - 1 ? first : segPoint(data[i + 1])!;
    area += p.x * q.y - q.x * p.y;
  }
  return area > 0;
}

// ---------------------------------------------------------------------------
// booleans (types/path/bool.cljc)
// ---------------------------------------------------------------------------

function addPrevious(content: readonly Seg[], first?: Point | null): Seg[] {
  return content.map((cmd, i) => {
    if (i === 0) return first != null ? { ...cmd, prev: first } : cmd;
    return { ...cmd, prev: segPoint(content[i - 1]) };
  });
}

function closePaths(content: readonly Seg[]): Seg[] {
  const out: Seg[] = [];
  let lastMove: Point | null = null;
  let lastPoint: Point | null = null;
  for (const seg0 of content) {
    const point = segPoint(seg0);
    let seg: Seg | null = seg0;
    if (seg0.command === 'close-path') {
      seg = lastPoint === null || dist(lastPoint, lastMove!) < 0.01 ? null : makeLineTo(lastMove!);
    }
    if (seg) out.push(seg);
    if (seg?.command === 'move-to') lastMove = point;
    lastPoint = point;
  }
  return out;
}

function splitCommand(cmd: Seg, values: number[] | null | undefined): Seg[] {
  const vals = values ?? [];
  if (cmd.command === 'line-to') return splitLineToRanges(cmd.prev as Point, cmd, vals);
  if (cmd.command === 'curve-to') return splitCurveToRanges(cmd.prev as Point, cmd, vals);
  return [cmd];
}

/** What a computation met that makes it unreliable (see {@link BoolContentReport}). */
interface Flags {
  inexact: boolean;
}

function splitTs(a: Seg, b: Seg, flags: Flags): number[] | null {
  if (a.command === 'line-to' && b.command === 'line-to')
    return lineLineIntersect(toLine(a), toLine(b))?.[0] ?? null;
  if (a.command === 'line-to' && b.command === 'curve-to')
    return lineCurveIntersect(toLine(a), toBezier(b))[0];
  if (a.command === 'curve-to' && b.command === 'line-to')
    return lineCurveIntersect(toLine(b), toBezier(a))[1];
  if (a.command === 'curve-to' && b.command === 'curve-to') {
    const ts = curveCurveIntersect(toBezier(a), toBezier(b))[0];
    // Two transversal cubics cross at most 9 times: more means they run along
    // each other, where the result hangs on the last bits of every float
    if (ts.length > 9) flags.inexact = true;
    return ts;
  }
  return [];
}

function contentIntersectSplit(
  a: readonly Seg[],
  b: readonly Seg[],
  srA: Rect,
  srB: Rect,
  flags: Flags,
): [Seg[], Seg[]] {
  const cache = new Map<Seg, Rect | null>();
  const sel = (seg: Seg) => {
    if (!cache.has(seg)) cache.set(seg, commandSelrect(seg));
    return cache.get(seg)!;
  };
  const overlapSegSelrect = (seg: Seg, r: Rect) =>
    seg.command !== 'move-to' && overlapsRects(sel(seg)!, r);
  const overlapSegs = (s1: Seg, s2: Seg) =>
    s1.command !== 'move-to' && s2.command !== 'move-to' && overlapsRects(sel(s1)!, sel(s2)!);
  const split = (s1: Seg, s2: Seg): Seg[] => {
    if (!overlapSegs(s1, s2)) return [s1];
    return addPrevious(splitCommand(s1, splitTs(s1, s2, flags)), s1.prev);
  };
  const splitOnContent = (seg: Seg, content: readonly Seg[], sr: Rect): Seg[] => {
    if (!overlapSegSelrect(seg, sr)) return [seg];
    let result = [seg];
    for (const cur of content.filter((o) => overlapSegs(seg, o)))
      result = result.flatMap((r) => split(r, cur));
    return result;
  };
  return [
    a.flatMap((seg) => splitOnContent(seg, b, srB)),
    b.flatMap((seg) => splitOnContent(seg, a, srA)),
  ];
}

const isSegment = (c: Seg) =>
  c.prev !== undefined && (c.command === 'line-to' || c.command === 'curve-to');

function midpoint(seg: Seg): Point {
  return seg.command === 'line-to' ? lineValues(toLine(seg), 0.5) : curveValues(toBezier(seg), 0.5);
}

function containsSegment(seg: Seg, content: readonly Seg[], sr: Rect, geom: GeomData[]): boolean {
  const p = midpoint(seg);
  return containsPoint(sr, p) && (isPointInGeomData(p, geom) || isPointInBorder(p, content));
}

function insideSegment(seg: Seg, sr: Rect, geom: GeomData[]): boolean {
  const p = midpoint(seg);
  return containsPoint(sr, p) && isPointInGeomData(p, geom);
}

function overlapSegment(seg: Seg, content: readonly Seg[]): boolean {
  if (seg.command !== 'line-to' && seg.command !== 'curve-to') return false;
  return content.some((o) => {
    if (o.command !== seg.command) return false;
    if (seg.command === 'line-to') {
      const [p1, q1] = toLine(seg);
      const [p2, q2] = toLine(o);
      return (
        (dist(p1, p2) < 0.1 && dist(q1, q2) < 0.1) || (dist(p1, q2) < 0.1 && dist(q1, p2) < 0.1)
      );
    }
    const [p1, q1, h11, h21] = toBezier(seg);
    const [p2, q2, h12, h22] = toBezier(o);
    return (
      (dist(p1, p2) < 0.1 && dist(q1, q2) < 0.1 && dist(h11, h12) < 0.1 && dist(h21, h22) < 0.1) ||
      (dist(p1, q2) < 0.1 && dist(q1, p2) < 0.1 && dist(h11, h22) < 0.1 && dist(h21, h12) < 0.1)
    );
  });
}

function fixMoveTo(content: readonly Seg[]): Seg[] {
  const out: Seg[] = [];
  let prev: Point | null = null;
  for (const cur of content) {
    const p = cur.prev ?? null;
    if (!(p === prev || (p && prev && p.x === prev.x && p.y === prev.y)))
      out.push(makeMoveTo(p as Point));
    const { prev: _drop, ...rest } = cur;
    out.push(rest);
    prev = segPoint(cur);
  }
  return out;
}

type Key = [number, number, number, number];

/** Penpot's comparator: equal when every coordinate is `close?`, else `compare` of the vectors. */
function compareKeys(a: Key, b: Key): number {
  if (close(a[2], b[2]) && close(a[3], b[3]) && close(a[0], b[0]) && close(a[1], b[1])) return 0;
  for (let i = 0; i < 4; i++) if (a[i]! !== b[i]!) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

interface RBNode {
  key: Key;
  red: boolean;
  left: RBNode | null;
  right: RBNode | null;
}

const red = (key: Key, left: RBNode | null, right: RBNode | null): RBNode => ({
  key,
  red: true,
  left,
  right,
});
const black = (key: Key, left: RBNode | null, right: RBNode | null): RBNode => ({
  key,
  red: false,
  left,
  right,
});
const blacken = (n: RBNode): RBNode => (n.red ? black(n.key, n.left, n.right) : n);
const isRed = (n: RBNode | null) => !!n && n.red;

/**
 * Clojure's `sorted-set-by` (`PersistentTreeMap`: a persistent red-black
 * tree, same insertion and balancing): with Penpot's tolerant comparator,
 * which is not transitive, whether a near-duplicate is found depends on the
 * tree's shape, so the shape is reproduced, not just the set semantics.
 */
class SortedSetBy {
  private root: RBNode | null = null;

  contains(key: Key): boolean {
    let t = this.root;
    while (t) {
      const c = compareKeys(key, t.key);
      if (c === 0) return true;
      t = c < 0 ? t.left : t.right;
    }
    return false;
  }

  conj(key: Key): void {
    const t = this.add(this.root, key);
    if (t) this.root = blacken(t);
  }

  /** `PersistentTreeMap.add`: null when the key is already there. */
  private add(t: RBNode | null, key: Key): RBNode | null {
    if (!t) return red(key, null, null);
    const c = compareKeys(key, t.key);
    if (c === 0) return null;
    const ins = this.add(c < 0 ? t.left : t.right, key);
    if (!ins) return null;
    return c < 0 ? addLeft(t, ins) : addRight(t, ins);
  }
}

function addLeft(t: RBNode, ins: RBNode): RBNode {
  return t.red ? red(t.key, ins, t.right) : balanceLeft(ins, t);
}

function addRight(t: RBNode, ins: RBNode): RBNode {
  return t.red ? red(t.key, t.left, ins) : balanceRight(ins, t);
}

/** `ins.balanceLeft(parent)` (Red / Black node classes). */
function balanceLeft(n: RBNode, parent: RBNode): RBNode {
  if (n.red) {
    if (isRed(n.left))
      return red(n.key, blacken(n.left!), black(parent.key, n.right, parent.right));
    if (isRed(n.right))
      return red(
        n.right!.key,
        black(n.key, n.left, n.right!.left),
        black(parent.key, n.right!.right, parent.right),
      );
  }
  return black(parent.key, n, parent.right);
}

function balanceRight(n: RBNode, parent: RBNode): RBNode {
  if (n.red) {
    if (isRed(n.right))
      return red(n.key, black(parent.key, parent.left, n.left), blacken(n.right!));
    if (isRed(n.left))
      return red(
        n.left!.key,
        black(parent.key, parent.left, n.left!.left),
        black(n.key, n.left!.right, n.right),
      );
  }
  return black(parent.key, parent.left, n);
}

function removeDuplicatedSegments(content: readonly Seg[]): Seg[] {
  const segments = new SortedSetBy();
  const out: Seg[] = [];
  for (const cur of content) {
    const fx = cur.prev!.x;
    const fy = cur.prev!.y;
    const tx = cur.params.x!;
    const ty = cur.params.y!;
    if (!segments.contains([fx, fy, tx, ty]) && !segments.contains([tx, ty, fx, fy])) out.push(cur);
    segments.conj([fx, fy, tx, ty]);
  }
  return out;
}

function closeContent(content: readonly Seg[]): Seg[] {
  return getSubpaths(closeSubpaths(content)).flatMap((sp) => sp.data);
}

function geomData(content: readonly Seg[]): GeomData[] {
  return closeContent(content)
    .filter((seg) => seg.command === 'line-to' || seg.command === 'curve-to')
    .map((seg) => ({
      command: seg.command as 'line-to' | 'curve-to',
      geom: seg.command === 'line-to' ? toLine(seg) : toBezier(seg),
      selrect: commandSelrect(seg)!,
    }));
}

/** `segment/content->selrect` (extremities, else the nodes). */
function contentSelrect(content: readonly Seg[]): Rect {
  const pts: Point[] = [];
  let from: Point | null = null;
  let start: Point | null = null;
  let segs = content;
  while (segs.length && segs[segs.length - 1]!.command === 'move-to') segs = segs.slice(0, -1);
  for (const sg of segs) {
    if (sg.command === 'move-to') {
      from = start = segPoint(sg);
      pts.push(from!);
    } else if (sg.command === 'close-path') {
      if (start) pts.push(start);
      from = start;
    } else if (sg.command === 'line-to') {
      const p = segPoint(sg)!;
      if (from) pts.push(from, p);
      from = p;
    } else {
      const p = segPoint(sg)!;
      if (from) {
        const curve: Bezier = [from, p, segPoint(sg, 'c1')!, segPoint(sg, 'c2')!];
        pts.push(from, p, ...curveExtremities(curve).map((t) => curveValues(curve, t)));
      }
      from = p;
    }
  }
  if (pts.length === 0) for (const sg of content) if (segPoint(sg)) pts.push(segPoint(sg)!);
  return pointsToRect(pts) ?? makeRect(0, 0, 0.01, 0.01);
}

function createUnion(a: Seg[], aSplit: Seg[], b: Seg[], bSplit: Seg[], srA: Rect, srB: Rect) {
  const aGeom = geomData(a);
  const bGeom = geomData(b);
  const content = [
    ...aSplit.filter((sg) => !containsSegment(sg, b, srB, bGeom)),
    ...bSplit.filter((sg) => !containsSegment(sg, a, srA, aGeom)),
  ];
  const contentGeom = geomData(content);
  const contentSr = contentSelrect(fixMoveTo(content));
  const border = bSplit.filter(
    (sg) =>
      containsSegment(sg, a, srA, aGeom) &&
      overlapSegment(sg, aSplit) &&
      !insideSegment(sg, contentSr, contentGeom),
  );
  return [...content, ...border];
}

function createDifference(a: Seg[], aSplit: Seg[], b: Seg[], bSplit: Seg[], srA: Rect, srB: Rect) {
  const aGeom = geomData(a);
  const bGeom = geomData(b);
  return [
    ...aSplit.filter((sg) => !containsSegment(sg, b, srB, bGeom)),
    ...bSplit.filter((sg) => containsSegment(sg, a, srA, aGeom) && !overlapSegment(sg, aSplit)),
  ];
}

function createIntersection(
  a: Seg[],
  aSplit: Seg[],
  b: Seg[],
  bSplit: Seg[],
  srA: Rect,
  srB: Rect,
) {
  const aGeom = geomData(a);
  const bGeom = geomData(b);
  return [
    ...aSplit.filter((sg) => containsSegment(sg, b, srB, bGeom)),
    ...bSplit.filter((sg) => containsSegment(sg, a, srA, aGeom)),
  ];
}

function boolPair(kind: BoolKind, a0: readonly Seg[], b0: readonly Seg[], flags: Flags): Seg[] {
  const reverse = kind !== 'union' && clockwise(b0) === clockwise(a0);
  const a = addPrevious(closePaths(a0));
  let bc = closePaths(b0);
  if (reverse) bc = reverseContent(bc);
  const b = addPrevious(bc);
  const srA = contentSelrect(a);
  const srB = contentSelrect(b);
  const [aSplit0, bSplit0] = contentIntersectSplit(a, b, srA, srB, flags);
  const aSplit = addPrevious(aSplit0).filter(isSegment);
  const bSplit = addPrevious(bSplit0).filter(isSegment);
  let content: Seg[];
  switch (kind) {
    case 'union':
      content = createUnion(a, aSplit, b, bSplit, srA, srB);
      break;
    case 'difference':
      content = createDifference(a, aSplit, b, bSplit, srA, srB);
      break;
    case 'intersection':
      content = createIntersection(a, aSplit, b, bSplit, srA, srB);
      break;
    case 'exclude':
      content = [...aSplit, ...bSplit];
      break;
  }
  return closeSubpaths(fixMoveTo(removeDuplicatedSegments(content)));
}

function toSeg(s: PathSegment): Seg {
  return { command: s.command, params: { ...s.params } };
}

function fromSeg(s: Seg): PathSegment {
  const p = s.params;
  switch (s.command) {
    case 'move-to':
    case 'line-to':
      return { command: s.command, params: { x: p.x!, y: p.y! } };
    case 'curve-to':
      return {
        command: 'curve-to',
        params: { x: p.x!, y: p.y!, c1x: p.c1x!, c1y: p.c1y!, c2x: p.c2x!, c2y: p.c2y! },
      };
    case 'close-path':
      return { command: 'close-path' };
  }
}

export interface BoolContentReport {
  /**
   * Operands with curves that run along each other (identical or nearly
   * coincident arcs): the curve intersection search then finds dozens of
   * hits whose rounding differs between JS and the JVM, so the result may
   * differ from the backend's. The caller should not trust it as exact.
   */
  inexact?: boolean;
}

/**
 * The content of a bool of `kind` over `contents` (its visible children's
 * paths, bottom first): Penpot's `calculate-content`, the operation folded
 * pairwise. Not rounded: Penpot stores the result as float32
 * (`toFloat32Content`). `report.inexact` flags inputs where it may differ
 * from the backend's (coincident curves).
 */
export function boolContent(
  kind: BoolKind,
  contents: ReadonlyArray<readonly PathSegment[]>,
  report?: BoolContentReport,
): PathSegment[] {
  if (contents.length === 0) return [];
  const flags: Flags = { inexact: false };
  let acc: Seg[] = contents[0]!.map(toSeg);
  for (let i = 1; i < contents.length; i++)
    acc = boolPair(kind, acc, contents[i]!.map(toSeg), flags);
  if (report && flags.inexact) report.inexact = true;
  return acc.map(fromSeg);
}
