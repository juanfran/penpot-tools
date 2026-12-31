import {
  applyToPoint,
  computeShapeGeometry,
  decomposeTransform,
  geometryFromMatrix,
  isIdentity,
  multiply,
  translate,
  type Matrix,
  type Rect,
  type ShapeGeometry,
} from '@penpot-tools/penpot-geom';
import type { MeasuredNode, MeasuredRect } from '../types';

/** Box around the nodes' boxes, empty ones skipped (1×1 at 0,0 when all are). */
export function contentBounds(nodes: readonly MeasuredNode[]): MeasuredRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { rect } of nodes) {
    if (rect.width === 0 && rect.height === 0) continue;
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  return Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : { x: 0, y: 0, width: 1, height: 1 };
}

/** Round to 0.01 px: below perception, keeps the stored numbers diff-friendly. */
export function snap(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : n;
}

/**
 * Page transform of every node: the product of its ancestors' and its own CSS
 * transforms, each applied around its `transform-origin`. `null` = identity.
 * `offset` maps walker coordinates to page coordinates.
 */
export function nodeMatrices(
  nodes: readonly MeasuredNode[],
  offset: { x: number; y: number },
): (Matrix | null)[] {
  const out: (Matrix | null)[] = nodes.map(() => null);
  const done = new Set<number>();
  // Parents first, whatever their index (synthetic boards come after their children).
  const order: MeasuredNode[] = [];
  const add = (n: MeasuredNode) => {
    if (done.has(n.index)) return;
    done.add(n.index);
    if (n.parentIndex !== null && nodes[n.parentIndex]) add(nodes[n.parentIndex]!);
    order.push(n);
  };
  for (const n of nodes) add(n);
  for (const n of order) {
    const parent = n.parentIndex === null ? null : out[n.parentIndex]!;
    let own: Matrix | null = null;
    if (n.transform) {
      const m = n.transform as Matrix;
      if (!isIdentity(m, 1e-9)) {
        const ox = offset.x + n.rect.x + (n.transformOrigin?.x ?? n.rect.width / 2);
        const oy = offset.y + n.rect.y + (n.transformOrigin?.y ?? n.rect.height / 2);
        own = multiply(translate(ox, oy), m, translate(-ox, -oy));
      }
    }
    out[n.index] = parent && own ? multiply(parent, own) : (own ?? parent);
  }
  return out;
}

/**
 * Penpot geometry for a layout box (page coordinates) under a page matrix.
 * Unrotated boxes are snapped to 0.01 px; transformed ones go through
 * penpot-geom (`geometryFromMatrix`), which yields rotation, flips and (for
 * skew/scale) the transform Penpot keeps.
 */
export function shapeGeometry(box: Rect, m: Matrix | null): ShapeGeometry {
  if (!m || isIdentity(m, 1e-9)) {
    return computeShapeGeometry({
      x: snap(box.x),
      y: snap(box.y),
      width: snap(Math.max(0, box.width)),
      height: snap(Math.max(0, box.height)),
    });
  }
  // A pure translation keeps the box axis-aligned: just move it.
  if (
    Math.abs(m.a - 1) < 1e-9 &&
    Math.abs(m.d - 1) < 1e-9 &&
    Math.abs(m.b) < 1e-9 &&
    Math.abs(m.c) < 1e-9
  ) {
    return shapeGeometry({ ...box, x: box.x + m.e, y: box.y + m.f }, null);
  }
  // Rotation/flip only (orthonormal linear part): the box keeps its size
  // and turns around its own centre, so store it the way Penpot does —
  // selrect = box centred on the transformed centre, rotation snapped
  // (Chromium serialises matrices with ~6 digits: -4deg reads -4.0000017).
  const colX = Math.hypot(m.a, m.b);
  const colY = Math.hypot(m.c, m.d);
  const ortho = Math.abs(m.a * m.c + m.b * m.d);
  if (Math.abs(colX - 1) < 1e-4 && Math.abs(colY - 1) < 1e-4 && ortho < 1e-4) {
    const d = decomposeTransform({ a: m.a, b: m.b, c: m.c, d: m.d, e: 0, f: 0 });
    const r = Math.round(d.rotation);
    const rotation = Math.abs(d.rotation - r) < 1e-3 ? r : Math.round(d.rotation * 1e4) / 1e4;
    const c = applyToPoint(m, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const width = snap(Math.max(0, box.width));
    const height = snap(Math.max(0, box.height));
    return computeShapeGeometry({
      x: snap(c.x - width / 2),
      y: snap(c.y - height / 2),
      width,
      height,
      rotation,
      flipX: d.flipX,
      flipY: d.flipY,
    });
  }
  return geometryFromMatrix(box, m);
}

/** Scale factors a matrix applies along its axes (1, 1 for rotations/flips). */
export function matrixScale(m: Matrix | null): { sx: number; sy: number } {
  if (!m) return { sx: 1, sy: 1 };
  return { sx: Math.hypot(m.a, m.b), sy: Math.hypot(m.c, m.d) };
}
