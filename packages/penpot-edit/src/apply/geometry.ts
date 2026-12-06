/**
 * The bit of 2D geometry `reg-objects` needs: recompute a group's selrect and
 * points from its children, honouring the group's own transform. Spec:
 * Penpot `update-group-selrect` (geom/shapes/transforms.cljc).
 */
import {
  boolShapeContent,
  pathShapeGeometry,
  type PathSourceShape,
} from '@penpot-tools/penpot-geom';
import { encodePathData, pathDataToString } from '@penpot-tools/penpot-model';
import type { ApplyContext } from './context.ts';
import type { Objects, ShapeRecord } from './util.ts';

export interface Pt {
  x: number;
  y: number;
}
export interface Mtx {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const IDENTITY: Mtx = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function multiply(m1: Mtx, m2: Mtx): Mtx {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

export function translate(x: number, y: number): Mtx {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

export function applyPt(p: Pt, m: Mtx): Pt {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

/** `transform-in`: apply `m` around `center`. */
export function transformIn(center: Pt, m: Mtx): Mtx {
  return multiply(multiply(translate(center.x, center.y), m), translate(-center.x, -center.y));
}

export function transformPoints(points: Pt[], center: Pt | null, m: Mtx): Pt[] {
  const mtx = center ? transformIn(center, m) : m;
  return points.map((p) => applyPt(p, mtx));
}

export function pointsToCenter(points: Pt[]): Pt {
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
  return { x: (minx + maxx) / 2, y: (miny + maxy) / 2 };
}

export function makeRect(x: number, y: number, width: number, height: number): Rect {
  const w = Math.max(width, 0.01);
  const h = Math.max(height, 0.01);
  return { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h };
}

export function pointsToRect(points: Pt[]): Rect | null {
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
  return makeRect(minx, miny, maxx - minx, maxy - miny);
}

export function rectToPoints(r: Rect): Pt[] {
  const w = Math.max(r.width, 0.01);
  const h = Math.max(r.height, 0.01);
  return [
    { x: r.x, y: r.y },
    { x: r.x + w, y: r.y },
    { x: r.x + w, y: r.y + h },
    { x: r.x, y: r.y + h },
  ];
}

function asMtx(v: unknown): Mtx {
  const m = v as Partial<Mtx> | null | undefined;
  if (!m || typeof m.a !== 'number') return IDENTITY;
  return { a: m.a, b: m.b ?? 0, c: m.c ?? 0, d: m.d ?? 1, e: m.e ?? 0, f: m.f ?? 0 };
}

/**
 * Penpot `update-group-selrect`, mutating `group`: selrect/points from the
 * union of the children's points (in the group's own rotated frame), x/y/
 * width/height from the selrect, flips cleared. The transform is kept.
 */
export function updateGroupSelrect(group: ShapeRecord, children: ShapeRecord[]): void {
  let points = children.flatMap((c) => (Array.isArray(c.points) ? (c.points as Pt[]) : []));
  const center = pointsToCenter(points);
  if (points.length === 0) points = (group.points as Pt[] | undefined) ?? [];
  if (points.length === 0) return;
  const transform = asMtx(group.transform);
  const inverse = asMtx(group.transformInverse);
  const basePoints = transformPoints(points, center, inverse);
  const baseRect = pointsToRect(basePoints)!;
  const newPoints = transformPoints(rectToPoints(baseRect), center, transform);
  const srTransform = transformIn(pointsToCenter(newPoints), inverse);
  const selrect = pointsToRect(transformPoints(newPoints, null, srTransform))!;
  group.selrect = selrect as unknown as ShapeRecord['selrect'];
  group.points = newPoints as ShapeRecord['points'];
  group.flipX = false;
  group.flipY = false;
  group.x = selrect.x;
  group.y = selrect.y;
  group.width = selrect.width;
  group.height = selrect.height;
}

/** Masked groups take the mask's (first child's) geometry. */
export function setMaskSelrect(group: ShapeRecord, mask: ShapeRecord | undefined): void {
  if (!mask) return;
  const sr = mask.selrect as unknown as Rect | undefined;
  group.selrect = mask.selrect;
  group.points = mask.points;
  if (sr) {
    group.x = sr.x;
    group.y = sr.y;
    group.width = sr.width;
    group.height = sr.height;
  }
  setOrDelete(group, 'flipX', mask.flipX);
  setOrDelete(group, 'flipY', mask.flipY);
}

function setOrDelete(s: ShapeRecord, k: string, v: unknown) {
  if (v === undefined || v === null) delete s[k];
  else s[k] = v;
}

/**
 * Bools: Penpot's `update-bool-shape` (`types/path.cljc`), run by the
 * backend on `reg-objects`: content recomputed from the visible children
 * (penpot-geom `boolShapeContent`, the same algorithm), selrect and points
 * from that content around the bool's transform. Stored in the read form
 * (float32 string), as a fresh `get-file` returns it.
 */
export function updateBoolShape(bool: ShapeRecord, objects: Objects, ctx?: ApplyContext): void {
  const lookup = (id: string) => objects[id] as unknown as PathSourceShape | undefined;
  let content;
  const report: { inexact?: boolean } = {};
  try {
    content = boolShapeContent(bool as unknown as PathSourceShape, lookup, report);
    if (report.inexact)
      ctx?.approximate(
        `bool ${String(bool.id)}: its operands have curves that run along each other; Penpot's own result may differ slightly (re-read after the write)`,
      );
  } catch (e) {
    ctx?.approximate(
      `bool ${String(bool.id)}: boolean content not recomputed locally (${String(e)})`,
    );
    return;
  }
  const geo = pathShapeGeometry(bool as unknown as PathSourceShape, content);
  bool['content'] = pathDataToString(
    encodePathData(
      content.map((sg) =>
        sg.command === 'close-path' ? { command: 'close-path', params: {} } : sg,
      ),
    ),
  );
  bool.selrect = geo.selrect as unknown as ShapeRecord['selrect'];
  bool.points = geo.points as unknown as ShapeRecord['points'];
}
