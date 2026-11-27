/** Stored-geometry edits for the planner, through penpot-geom. */
import {
  computeShapeGeometry,
  moveShape,
  multiply,
  resizeShape,
  scale,
  setShapeRotation,
  transformShape,
  translate,
  type GeometryPatch,
  type Matrix,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { boxOf, deepEqual, type Rec, type ShapeRec } from './shapes.ts';
import type { Box } from './measure.ts';

export const EPS = 0.01;

/** The geometry fields of a shape, filled in when a (synthetic) shape lacks them. */
export function storedGeometry(shape: ShapeRec): StoredGeometry {
  const box = boxOf(shape);
  const has = shape['selrect'] && shape['points'] && shape['transform'];
  if (has) return shape as unknown as StoredGeometry;
  const g = computeShapeGeometry({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotation: (shape['rotation'] as number | undefined) ?? 0,
    flipX: !!shape['flipX'],
    flipY: !!shape['flipY'],
  });
  return { ...(shape as unknown as StoredGeometry), ...g, content: shape['content'] };
}

const GEOM_KEYS = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'content',
] as const;

function merge(work: Rec, patch: GeometryPatch): void {
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) work[k] = v;
}

export interface Delta {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export function isZeroDelta(d: Delta): boolean {
  return (
    Math.abs(d.dx) < EPS && Math.abs(d.dy) < EPS && Math.abs(d.dw) < EPS && Math.abs(d.dh) < EPS
  );
}

/**
 * Apply a measured delta (top-left move + size change of the unrotated box)
 * and an optional new rotation to a stored shape. Returns only the attributes
 * that change, or null.
 */
export function deltaPatch(shape: ShapeRec, d: Delta, rotation?: number): Rec | null {
  if (isZeroDelta(d) && rotation === undefined) return null;
  const before = storedGeometry(shape) as unknown as Rec;
  let work: Rec = { ...before };
  const box = boxOf(shape);
  if (Math.abs(d.dw) >= EPS || Math.abs(d.dh) >= EPS) {
    merge(
      work,
      resizeShape(
        work as unknown as StoredGeometry,
        Math.max(0.01, box.width + d.dw),
        Math.max(0.01, box.height + d.dh),
        { anchor: 'center' },
      ),
    );
  }
  const dcx = d.dx + d.dw / 2;
  const dcy = d.dy + d.dh / 2;
  if (Math.abs(dcx) >= 1e-6 || Math.abs(dcy) >= 1e-6)
    merge(work, moveShape(work as unknown as StoredGeometry, dcx, dcy));
  if (
    rotation !== undefined &&
    Math.abs((((rotation - ((before['rotation'] as number) ?? 0)) % 360) + 360) % 360) > 1e-6
  ) {
    merge(work, setShapeRotation(work as unknown as StoredGeometry, rotation));
  }
  return changedGeometry(shape, work);
}

/** Apply a page-space affine map (unmeasured descendants). */
export function matrixPatch(shape: ShapeRec, m: Matrix): Rec | null {
  const before = storedGeometry(shape) as unknown as Rec;
  const work: Rec = { ...before };
  merge(work, transformShape(work as unknown as StoredGeometry, m));
  return changedGeometry(shape, work);
}

function changedGeometry(shape: ShapeRec, work: Rec): Rec | null {
  const out: Rec = {};
  for (const k of GEOM_KEYS) {
    if (work[k] === undefined) continue;
    // Synthetic shapes without these keep reading them as the defaults.
    if (shape[k] === undefined && k === 'rotation' && work[k] === 0) continue;
    if (
      shape[k] === undefined &&
      (k === 'transform' || k === 'transformInverse') &&
      isIdentityRec(work[k])
    )
      continue;
    if (!deepEqual(round6(work[k]), round6(shape[k]))) out[k] = work[k];
  }
  return Object.keys(out).length ? out : null;
}

function round6(v: unknown): unknown {
  if (typeof v === 'number') return Math.round(v * 1e5) / 1e5;
  if (Array.isArray(v)) return v.map(round6);
  if (v && typeof v === 'object') {
    const o: Rec = {};
    for (const [k, x] of Object.entries(v)) o[k] = round6(x);
    return o;
  }
  return v;
}

/** Box → box affine map. */
export function boxMap(from: Box, to: Box): Matrix {
  const sx = from.width > 0 ? to.width / from.width : 1;
  const sy = from.height > 0 ? to.height / from.height : 1;
  return multiply(translate(to.x, to.y), scale(sx, sy), translate(-from.x, -from.y));
}

export function translationMap(dx: number, dy: number): Matrix {
  return translate(dx, dy);
}

export function newGeometry(box: Box, rotation = 0): Rec {
  return computeShapeGeometry({ ...box, rotation }) as unknown as Rec;
}

/** Translate text position-data entries. */
export function translatePositionData(pd: unknown, dx: number, dy: number): unknown {
  if (!Array.isArray(pd)) return pd;
  return pd.map((e: Rec) => ({ ...e, x: (e['x'] as number) + dx, y: (e['y'] as number) + dy }));
}

function isIdentityRec(m: unknown): boolean {
  const r = m as Record<string, number> | undefined;
  return !!r && r['a'] === 1 && r['b'] === 0 && r['c'] === 0 && r['d'] === 1 && !r['e'] && !r['f'];
}
