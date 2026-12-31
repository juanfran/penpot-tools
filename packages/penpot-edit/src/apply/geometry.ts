/**
 * The bit of 2D geometry `reg-objects` needs: recompute a group's selrect and
 * points from its children, honouring the group's own transform. Spec:
 * Penpot `update-group-selrect` (geom/shapes/transforms.cljc).
 */
import {
  applyToPoints,
  around,
  boolShapeContent,
  identity,
  moveShape,
  pathShapeGeometry,
  pointsCenter,
  pointsToSelrect,
  rectToPoints,
  type Matrix,
  type PathSourceShape,
  type Point,
  type Selrect,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { encodePathData, pathDataToString } from '@penpot-tools/penpot-model';
import type { ApplyContext } from './context.ts';
import type { Objects, ShapeRecord } from './util.ts';

function asMtx(v: unknown): Matrix {
  const m = v as Partial<Matrix> | null | undefined;
  if (!m || typeof m.a !== 'number') return identity();
  return { a: m.a, b: m.b ?? 0, c: m.c ?? 0, d: m.d ?? 1, e: m.e ?? 0, f: m.f ?? 0 };
}

/**
 * Penpot `update-group-selrect`, mutating `group`: selrect/points from the
 * union of the children's points (in the group's own rotated frame), x/y/
 * width/height from the selrect, flips cleared. The transform is kept.
 */
export function updateGroupSelrect(group: ShapeRecord, children: ShapeRecord[]): void {
  let points = children.flatMap((c) => (Array.isArray(c.points) ? (c.points as Point[]) : []));
  const center = pointsCenter(points);
  if (points.length === 0) points = (group.points as Point[] | undefined) ?? [];
  if (points.length === 0) return;
  const transform = asMtx(group.transform);
  const inverse = asMtx(group.transformInverse);
  const baseRect = pointsToSelrect(applyToPoints(around(inverse, center), points))!;
  const newPoints = applyToPoints(around(transform, center), rectToPoints(baseRect));
  const selrect = pointsToSelrect(
    applyToPoints(around(inverse, pointsCenter(newPoints)), newPoints),
  )!;
  group.selrect = selrect as unknown as ShapeRecord['selrect'];
  group.points = newPoints as ShapeRecord['points'];
  group.flipX = false;
  group.flipY = false;
  group.x = selrect.x;
  group.y = selrect.y;
  group.width = selrect.width;
  group.height = selrect.height;
}

/**
 * `shape` moved by (dx, dy), as Penpot's `gsh/move`: selrect, points and x/y,
 * absolute path content for paths/bools, text `positionData` entries. A new
 * object; `shape` is not mutated.
 */
export function movedShape(shape: ShapeRecord, dx: number, dy: number): ShapeRecord {
  const out = structuredClone(shape);
  if (dx === 0 && dy === 0) return out;
  if (out.selrect) {
    const patch = moveShape(out as unknown as StoredGeometry, dx, dy);
    Object.assign(out, patch);
  }
  const pd = out['positionData'];
  if (Array.isArray(pd)) {
    out['positionData'] = pd.map((e: Record<string, unknown>) => ({
      ...e,
      ...(typeof e['x'] === 'number' ? { x: (e['x'] as number) + dx } : {}),
      ...(typeof e['y'] === 'number' ? { y: (e['y'] as number) + dy } : {}),
    }));
  }
  return out;
}

/** Masked groups take the mask's (first child's) geometry. */
export function setMaskSelrect(group: ShapeRecord, mask: ShapeRecord | undefined): void {
  if (!mask) return;
  const sr = mask.selrect as unknown as Selrect | undefined;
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
 * (float32 string), as a fresh `get-file` returns it. `v221` =
 * `isPenpot221File`: each version computes it its own way, and an undo checks
 * what the backend stored.
 */
export function updateBoolShape(
  bool: ShapeRecord,
  objects: Objects,
  v221: boolean,
  ctx?: ApplyContext,
): void {
  const lookup = (id: string) => objects[id] as unknown as PathSourceShape | undefined;
  let content;
  const report: { inexact?: boolean } = {};
  try {
    content = boolShapeContent(bool as unknown as PathSourceShape, lookup, report, !v221);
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
  const geo = pathShapeGeometry(bool as unknown as PathSourceShape, content, !v221);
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
