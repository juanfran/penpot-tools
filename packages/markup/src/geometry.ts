/** Stored-geometry edits for the planner, through penpot-geom. */
import {
  applyToVector,
  around,
  computeShapeGeometry,
  decomposeTransform,
  invert,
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
  'flipX',
  'flipY',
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
    if (shape[k] === undefined && (k === 'flipX' || k === 'flipY') && !work[k]) continue;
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

// ---------------------------------------------------------------------------
// CSS transforms of the editable markup (rotation and flips)
// ---------------------------------------------------------------------------

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** The linear part of a stored `transform` (identity when missing). */
export function linearOf(m: unknown): Matrix {
  const r = m as Partial<Matrix> | null | undefined;
  if (!r || typeof r.a !== 'number') return IDENTITY;
  return { a: r.a, b: r.b ?? 0, c: r.c ?? 0, d: r.d ?? 1, e: 0, f: 0 };
}

export function isIdentityLinear(m: Matrix, eps = 1e-4): boolean {
  return (
    Math.abs(m.a - 1) < eps && Math.abs(m.b) < eps && Math.abs(m.c) < eps && Math.abs(m.d - 1) < eps
  );
}

export function sameLinear(a: Matrix, b: Matrix, eps = 1e-3): boolean {
  return (
    Math.abs(a.a - b.a) < eps &&
    Math.abs(a.b - b.b) < eps &&
    Math.abs(a.c - b.c) < eps &&
    Math.abs(a.d - b.d) < eps
  );
}

function num(s: string): number {
  return parseFloat(s);
}

function angle(s: string): number | null {
  const m = /^(-?[\d.]+(?:e[-+]?\d+)?)(deg|rad|turn|grad)?$/i.exec(s.trim());
  if (!m) return null;
  const v = num(m[1]!);
  switch ((m[2] ?? 'deg').toLowerCase()) {
    case 'rad':
      return (v * 180) / Math.PI;
    case 'turn':
      return v * 360;
    case 'grad':
      return v * 0.9;
    default:
      return v;
  }
}

/**
 * The linear part of a CSS `transform` as the editable markup writes it:
 * `matrix(a, b, c, d, e, f)` (a shape's rotation and flips), `rotate(Ndeg)`
 * (clockwise, like Penpot's rotation), `scaleX(-1)` / `scaleY(-1)` /
 * `scale(sx, sy)`; `translate()` places top-level layers and is not part of
 * it. Anything else, or a matrix that scales or skews, is an error (Penpot
 * stores sizes in width/height, not in the transform).
 */
export function cssLinearTransform(value: string | undefined): { m: Matrix } | { error: string } {
  let m: Matrix = IDENTITY;
  const v = (value ?? '').trim();
  if (!v || v === 'none') return { m };
  const re = /([a-zA-Z0-9]+)\(([^)]*)\)/g;
  let rest = v;
  let f: RegExpExecArray | null;
  while ((f = re.exec(v))) {
    rest = rest.replace(f[0], '');
    const fn = f[1]!.toLowerCase();
    const args = f[2]!.split(/[\s,]+/).filter(Boolean);
    let step: Matrix | null = null;
    if (fn === 'translate' || fn === 'translatex' || fn === 'translatey') continue;
    if (fn === 'matrix' && args.length === 6 && args.every((a) => Number.isFinite(num(a)))) {
      step = { a: num(args[0]!), b: num(args[1]!), c: num(args[2]!), d: num(args[3]!), e: 0, f: 0 };
    } else if (fn === 'rotate' && args.length === 1 && angle(args[0]!) !== null) {
      const r = (angle(args[0]!)! * Math.PI) / 180;
      step = { a: Math.cos(r), b: Math.sin(r), c: -Math.sin(r), d: Math.cos(r), e: 0, f: 0 };
    } else if (fn === 'scalex' && args.length === 1) {
      step = { a: num(args[0]!), b: 0, c: 0, d: 1, e: 0, f: 0 };
    } else if (fn === 'scaley' && args.length === 1) {
      step = { a: 1, b: 0, c: 0, d: num(args[0]!), e: 0, f: 0 };
    } else if (fn === 'scale' && (args.length === 1 || args.length === 2)) {
      const sx = num(args[0]!);
      step = { a: sx, b: 0, c: 0, d: args.length === 2 ? num(args[1]!) : sx, e: 0, f: 0 };
    }
    if (!step || ![step.a, step.b, step.c, step.d].every(Number.isFinite))
      return { error: `transform ${f[0]} is not supported (use matrix(), rotate() or a flip)` };
    m = multiply(m, step);
  }
  if (rest.trim()) return { error: `transform "${v}" is not supported` };
  const colX = Math.hypot(m.a, m.b);
  const colY = Math.hypot(m.c, m.d);
  if (
    Math.abs(colX - 1) > 2e-3 ||
    Math.abs(colY - 1) > 2e-3 ||
    Math.abs(m.a * m.c + m.b * m.d) > 2e-3
  )
    return {
      error: `transform "${v}" scales or skews: only rotation and flips are kept in a transform (set the size with width/height)`,
    };
  return { m };
}

/** Rotation (clockwise degrees, Penpot's) and flips of a linear transform. */
export function rotationOf(m: Matrix): { rotation: number; flipX: boolean; flipY: boolean } {
  const d = decomposeTransform(m);
  // the markup writes 4 decimals: 0.7071 is 45°, not 44.9993°
  const r = Math.round(d.rotation * 100) / 100;
  const rotation = Math.abs(r - d.rotation) < 0.01 ? r % 360 : d.rotation;
  return { rotation, flipX: d.flipX, flipY: d.flipY };
}

/** `m⁻¹` of an orthonormal linear map (identity on failure). */
export function invertLinear(m: Matrix): Matrix {
  return invert(m) ?? IDENTITY;
}

/** A vector through a linear map. */
export function mapVector(m: Matrix, x: number, y: number): { x: number; y: number } {
  return applyToVector(m, { x, y });
}

/** `m` applied around `c` (page space). */
export function aroundPoint(m: Matrix, c: { x: number; y: number }): Matrix {
  return around(m, c);
}

/**
 * Apply page-space `m` to a shape whose geometry may already carry earlier
 * edits (`edited`); returns every geometry attribute that differs from the
 * stored `shape`, or null.
 */
export function affinePatch(shape: ShapeRec, edited: Rec | undefined, m: Matrix): Rec | null {
  const base = storedGeometry(shape) as unknown as Rec;
  const work: Rec = { ...base, ...edited };
  merge(work, transformShape(work as unknown as StoredGeometry, m));
  return changedGeometry(shape, work);
}

/** Geometry for a new layer: its box, then rotation and flips (Penpot's order). */
export function newGeometryWith(box: Box, m: Matrix): Rec {
  const r = rotationOf(m);
  return computeShapeGeometry({ ...box, ...r }) as unknown as Rec;
}
