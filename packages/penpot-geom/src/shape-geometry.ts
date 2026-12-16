import {
  applyToPoint,
  applyToPoints,
  applyToVector,
  around,
  cleanMatrix,
  determinant,
  identity,
  invert,
  isIdentity,
  isTranslation,
  multiply,
  rotate,
  scale,
  translate,
} from './matrix.ts';
import { pathSelrect } from './path/bounds.ts';
import { parsePathContent, samePathContent } from './path/parse.ts';
import { serializePathData } from './path/serialize.ts';
import { toFloat32Content, transformPathContent } from './path/transform.ts';
import type { PathContentInput, PathSegment } from './path/types.ts';
import { MIN_SIZE, makeSelrect, pointsCenter, rectCenter, rectToPoints } from './rect.ts';
import type { Matrix, Point, Points, Rect, Selrect } from './types.ts';

/**
 * Penpot shape geometry (spec: `common/src/app/common/geom/shapes/transforms.cljc`,
 * `types/shape.cljc` `setup-rect`, `types/modifiers.cljc`).
 *
 * - `selrect` is the UNROTATED box, centred on the shape's visual centre.
 *   `x`/`y`/`width`/`height` equal the selrect (except for paths/bools, which
 *   store them as null).
 * - `transform` is the linear part only (e = f = 0): R(rotation)·diag(±1, ±1),
 *   applied around the selrect centre. `transformInverse` is its inverse.
 * - `points` are the selrect corners tl, tr, br, bl, each mapped by
 *   T(c)·transform·T(−c). With a flip, points[0] is no longer the visual
 *   top-left: it is where the original top-left corner went.
 * - `rotation` is degrees in [0, 360), positive = clockwise on screen.
 * - A flip negates the rotation when an odd number of axes flips
 *   (`adjust-shape-flips`), which keeps transform = R(rotation)·diag(fx, fy).
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GeometryInput extends Box {
  /** Degrees, clockwise on screen (Penpot's convention). */
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export interface ShapeGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  selrect: Selrect;
  points: Points;
  transform: Matrix;
  transformInverse: Matrix;
}

/** Geometry of a path/bool shape: Penpot keeps x/y/width/height null for them. */
export type PathGeometry = Omit<ShapeGeometry, 'x' | 'y' | 'width' | 'height'>;

/** The geometry fields read from a stored shape (Penpot JSON, camelCase). */
export interface StoredGeometry {
  type?: string;
  selrect: Rect;
  points?: readonly Point[] | null;
  transform?: Matrix | null;
  transformInverse?: Matrix | null;
  rotation?: number | null;
  flipX?: boolean | null;
  flipY?: boolean | null;
  content?: PathContentInput | unknown;
}

/** Attributes to send in a `mod-obj` after a geometric edit. */
export interface GeometryPatch {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  selrect: Selrect;
  points: Points;
  transform?: Matrix;
  transformInverse?: Matrix;
  /** Only for path/bool shapes; same form (string or segments) as the input content. */
  content?: string | PathSegment[];
}

export function normalizeRotation(deg: number): number {
  const r = ((deg % 360) + 360) % 360;
  // Snap float noise so 359.9999999999 reads as 0.
  if (Math.abs(r - 360) < 1e-9 || Math.abs(r) < 1e-9) return 0;
  return r;
}

/** transform = R(rotation)·diag(fx, fy), with exact identity when there is nothing to apply. */
export function rotationFlipMatrix(rotation: number, flipX = false, flipY = false): Matrix {
  const rot = normalizeRotation(rotation);
  if (rot === 0 && !flipX && !flipY) return identity();
  const r = exactRotation(rot);
  return cleanMatrix(multiply(r, scale(flipX ? -1 : 1, flipY ? -1 : 1)), 1e-15);
}

/** Rotation matrix with exact values at multiples of 90° (cos(90°) is 6e-17 otherwise). */
function exactRotation(deg: number): Matrix {
  switch (deg) {
    case 0:
      return identity();
    case 90:
      return { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 };
    case 180:
      return { a: -1, b: 0, c: 0, d: -1, e: 0, f: 0 };
    case 270:
      return { a: 0, b: -1, c: 1, d: 0, e: 0, f: 0 };
    default:
      return rotate(deg);
  }
}

function pointsFor(selrect: Rect, transform: Matrix): Points {
  const corners = rectToPoints(selrect);
  if (isIdentity(transform, 0)) return corners;
  return applyToPoints(around(transform, rectCenter(selrect)), corners);
}

/**
 * Box + rotation + flips → everything Penpot stores. The box is the
 * unrotated rect; rotation and flips are applied around its centre.
 */
export function computeShapeGeometry(input: GeometryInput): ShapeGeometry {
  const selrect = makeSelrect(input.x, input.y, input.width, input.height);
  const flipX = !!input.flipX;
  const flipY = !!input.flipY;
  const rotation = normalizeRotation(input.rotation ?? 0);
  const transform = rotationFlipMatrix(rotation, flipX, flipY);
  return {
    x: selrect.x,
    y: selrect.y,
    width: selrect.width,
    height: selrect.height,
    rotation,
    flipX,
    flipY,
    selrect,
    points: pointsFor(selrect, transform),
    transform,
    transformInverse: invertOrIdentity(transform),
  };
}

function invertOrIdentity(m: Matrix): Matrix {
  if (isIdentity(m, 0)) return identity();
  return cleanMatrix(invert(m) ?? identity(), 1e-15);
}

export interface DecomposedGeometry extends Box {
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  /** True when `transform` is not a rotation+flip (skew/scale): rotation is then approximate. */
  skewed: boolean;
}

/** Candidate rotation for transform L = R(θ)·F, with F = diag(fx, fy). */
function rotationFor(l: Matrix, fx: boolean, _fy: boolean): number {
  // R = L·F⁻¹ = L·F (F is its own inverse); its first column only depends on fx.
  const a = l.a * (fx ? -1 : 1);
  const b = l.b * (fx ? -1 : 1);
  return normalizeRotation((Math.atan2(b, a) * 180) / Math.PI);
}

function angleDistance(a: number, b: number): number {
  const d = Math.abs(normalizeRotation(a) - normalizeRotation(b));
  return Math.min(d, 360 - d);
}

/**
 * Derive rotation and flips from a transform. The stored flags/rotation are
 * used to break ties: a 180° turn equals flipping both axes, and a single
 * flip can be read as flipX at θ or flipY at θ+180. Files imported from
 * other tools often store a flipped transform without the flags.
 */
export function decomposeTransform(
  transform: Matrix | null | undefined,
  hint: { rotation?: number | null; flipX?: boolean | null; flipY?: boolean | null } = {},
): { rotation: number; flipX: boolean; flipY: boolean; skewed: boolean } {
  const l = transform ?? identity();
  const det = determinant(l);
  const candidates: Array<[boolean, boolean]> =
    det >= 0
      ? [
          [false, false],
          [true, true],
        ]
      : [
          [true, false],
          [false, true],
        ];
  const hx = !!hint.flipX;
  const hy = !!hint.flipY;
  let chosen = candidates.find(([fx, fy]) => fx === hx && fy === hy);
  if (!chosen && hint.rotation != null) {
    chosen = candidates.find(
      ([fx, fy]) => angleDistance(rotationFor(l, fx, fy), hint.rotation!) < 1e-3,
    );
  }
  chosen ??= candidates[0]!;
  const [flipX, flipY] = chosen;

  const colX = Math.hypot(l.a, l.b);
  const colY = Math.hypot(l.c, l.d);
  const ortho = Math.abs(l.a * l.c + l.b * l.d);
  const skewed = Math.abs(colX - 1) > 1e-4 || Math.abs(colY - 1) > 1e-4 || ortho > 1e-4;
  let rotation = rotationFor(l, flipX, flipY);
  // Keep the stored value when it agrees: it avoids float drift (e.g. 30 vs 29.999999).
  if (hint.rotation != null && angleDistance(rotation, hint.rotation) < 1e-6) {
    rotation = normalizeRotation(hint.rotation);
  }
  return { rotation, flipX, flipY, skewed };
}

/** Stored shape → box + rotation + flips (the inverse of `computeShapeGeometry`). */
export function decomposeShapeGeometry(shape: StoredGeometry): DecomposedGeometry {
  const { x, y, width, height } = shape.selrect;
  return { x, y, width, height, ...decomposeTransform(shape.transform, shape) };
}

/**
 * Penpot `calculate-geometry`: given the 4 transformed corners (tl, tr, br,
 * bl of the original box), rebuild selrect/transform. Use it for shapes
 * placed through an arbitrary affine matrix (SVG `transform`, a parent
 * group's matrix). Skew survives in `transform` as Penpot keeps it.
 */
export function geometryFromPoints(
  points: Points,
  hint: { rotation?: number; flipX?: boolean; flipY?: boolean } = {},
): ShapeGeometry {
  const [p0, p1, , p3] = points;
  const center = pointsCenter(points);
  const width = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const height = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const selrect = makeSelrect(center.x - width / 2, center.y - height / 2, width, height);
  // Linear map taking the selrect axes onto the point edges.
  const w = Math.max(width, MIN_SIZE);
  const h = Math.max(height, MIN_SIZE);
  let transform = cleanMatrix(
    {
      a: (p1.x - p0.x) / w,
      b: (p1.y - p0.y) / w,
      c: (p3.x - p0.x) / h,
      d: (p3.y - p0.y) / h,
      e: 0,
      f: 0,
    },
    1e-12,
  );
  if (isIdentity(transform, 1e-9)) transform = identity();
  const d = decomposeTransform(transform, hint);
  return {
    x: selrect.x,
    y: selrect.y,
    width: selrect.width,
    height: selrect.height,
    rotation: d.rotation,
    flipX: d.flipX,
    flipY: d.flipY,
    selrect,
    points: [...points] as Points,
    transform,
    transformInverse: invertOrIdentity(transform),
  };
}

/** Place a local box through an affine matrix (e.g. an SVG element with `transform`). */
export function geometryFromMatrix(box: Box, m: Matrix): ShapeGeometry {
  return geometryFromPoints(applyToPoints(m, rectToPoints(box)));
}

/**
 * Geometry for a new path shape: selrect = bounding box of the curve,
 * points = its corners, identity transform. Coordinates are rounded to
 * float32 first because that is what Penpot will store.
 */
export function pathGeometry(content: PathContentInput): PathGeometry {
  const segs = toFloat32Content(parsePathContent(content));
  const selrect = pathSelrect(segs);
  return {
    rotation: 0,
    flipX: false,
    flipY: false,
    selrect,
    points: rectToPoints(selrect),
    transform: identity(),
    transformInverse: identity(),
  };
}

/** Union bounding box of the children's `points` — the selrect Penpot gives an unrotated group. */
export function groupGeometry(
  children: ReadonlyArray<{ points: readonly Point[] }>,
): ShapeGeometry {
  const pts = children.flatMap((c) => c.points);
  if (pts.length === 0) return computeShapeGeometry({ x: 0, y: 0, width: 0.01, height: 0.01 });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return computeShapeGeometry({ x: minX, y: minY, width: maxX - minX, height: maxY - minY });
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

function isPathLike(shape: StoredGeometry): boolean {
  return shape.type === 'path' || shape.type === 'bool';
}

function storedPoints(shape: StoredGeometry): Points {
  const pts = shape.points;
  if (pts && pts.length === 4) return pts.map((p) => ({ x: p.x, y: p.y })) as Points;
  return pointsFor(shape.selrect, shape.transform ?? identity());
}

function contentPatch(shape: StoredGeometry, m: Matrix): string | PathSegment[] | undefined {
  if (!isPathLike(shape) || shape.content == null) return undefined;
  const raw = shape.content as PathContentInput;
  const moved = transformPathContent(parsePathContent(raw), m);
  // left where it was (a zero move, a resize of 1): no change, whatever spelling
  // `raw` has (`640.0` would come back `640` and read as an edit)
  if (samePathContent(raw, moved, 1e-9)) return undefined;
  return typeof raw === 'string' ? serializePathData(moved) : moved;
}

function withBox(shape: StoredGeometry, patch: GeometryPatch): GeometryPatch {
  if (isPathLike(shape)) return patch;
  return {
    ...patch,
    x: patch.selrect.x,
    y: patch.selrect.y,
    width: patch.selrect.width,
    height: patch.selrect.height,
  };
}

/** Move by (dx, dy). Rotation and transform are untouched (Penpot `move`). */
export function moveShape(shape: StoredGeometry, dx: number, dy: number): GeometryPatch {
  const s = shape.selrect;
  const selrect = makeSelrect(s.x + dx, s.y + dy, s.width, s.height);
  const points = storedPoints(shape).map((p) => ({ x: p.x + dx, y: p.y + dy })) as Points;
  const patch: GeometryPatch = { selrect, points };
  const content = contentPatch(shape, translate(dx, dy));
  if (content !== undefined) patch.content = content;
  return withBox(shape, patch);
}

/** Move so the selrect's x/y lands on (x, y) (Penpot `absolute-move`). */
export function moveShapeTo(shape: StoredGeometry, x: number, y: number): GeometryPatch {
  return moveShape(shape, x - shape.selrect.x, y - shape.selrect.y);
}

export interface ResizeOptions {
  /**
   * Fixed point. `'origin'` (default, what Penpot's measures panel does) keeps
   * `points[0]` in place; `'center'` keeps the centre.
   */
  anchor?: 'origin' | 'center';
}

/** Change width/height in the shape's own (rotated) axes, keeping rotation and flips. */
export function resizeShape(
  shape: StoredGeometry,
  width: number,
  height: number,
  opts: ResizeOptions = {},
): GeometryPatch {
  const old = shape.selrect;
  const l = shape.transform ?? identity();
  const w0 = Math.max(old.width, MIN_SIZE);
  const h0 = Math.max(old.height, MIN_SIZE);
  const w1 = Math.max(width, MIN_SIZE);
  const h1 = Math.max(height, MIN_SIZE);
  const c0 = rectCenter(old);
  const shift =
    opts.anchor === 'center'
      ? { x: 0, y: 0 }
      : applyToVector(l, { x: (w1 - w0) / 2, y: (h1 - h0) / 2 });
  const c1 = { x: c0.x + shift.x, y: c0.y + shift.y };
  const selrect = makeSelrect(c1.x - w1 / 2, c1.y - h1 / 2, w1, h1);
  const points = pointsFor(selrect, l);
  const patch: GeometryPatch = { selrect, points };
  if (isPathLike(shape)) {
    // Old frame → new frame: un-rotate around c0, scale, re-rotate around c1.
    const li = invert(l) ?? identity();
    const m = multiply(
      translate(c1.x, c1.y),
      l,
      scale(w1 / w0, h1 / h0),
      li,
      translate(-c0.x, -c0.y),
    );
    const content = contentPatch(shape, m);
    if (content !== undefined) patch.content = content;
  }
  return withBox(shape, patch);
}

/**
 * Apply an arbitrary affine matrix (in page coordinates) to a shape, the way
 * Penpot's `apply-transform` does: points are transformed, flips toggled when
 * an axis reverses, selrect/transform rebuilt from the points, path content
 * transformed. Pure translations keep the transform as is.
 */
export function transformShape(shape: StoredGeometry, m: Matrix): GeometryPatch {
  if (isTranslation(m)) return moveShape(shape, m.e, m.f);

  const oldPts = storedPoints(shape);
  const pts = applyToPoints(m, oldPts);

  // adjust-shape-flips: an axis whose direction reverses toggles its flip flag.
  const dot = (a: Point, b: Point, c: Point, d: Point) =>
    (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y);
  const revX = dot(oldPts[0], oldPts[1], pts[0], pts[1]) < 0;
  const revY = dot(oldPts[0], oldPts[3], pts[0], pts[3]) < 0;
  const flipX = revX ? !shape.flipX : !!shape.flipX;
  const flipY = revY ? !shape.flipY : !!shape.flipY;

  // Expected rotation, used only to disambiguate the decomposition.
  const linear = { ...m, e: 0, f: 0 };
  const newL = multiply(linear, shape.transform ?? identity());
  const g = geometryFromPoints(pts, { flipX, flipY, rotation: rotationFor(newL, flipX, flipY) });
  const patch: GeometryPatch = {
    selrect: g.selrect,
    points: g.points,
    transform: g.transform,
    transformInverse: g.transformInverse,
    rotation: g.rotation,
    flipX: g.flipX,
    flipY: g.flipY,
  };
  const content = contentPatch(shape, m);
  if (content !== undefined) patch.content = content;
  return withBox(shape, patch);
}

/** Rotate by `delta` degrees around `center` (default: the shape's centre). */
export function rotateShape(shape: StoredGeometry, delta: number, center?: Point): GeometryPatch {
  const own = rectCenter(shape.selrect);
  const c = center ?? own;
  const d = decomposeShapeGeometry(shape);
  if (!d.skewed && Math.abs(c.x - own.x) < 1e-9 && Math.abs(c.y - own.y) < 1e-9) {
    // Turning around its own centre leaves the selrect untouched: rebuild exactly.
    const g = computeShapeGeometry({
      ...d,
      x: shape.selrect.x,
      y: shape.selrect.y,
      rotation: (shape.rotation ?? d.rotation) + delta,
    });
    const patch: GeometryPatch = {
      selrect: g.selrect,
      points: g.points,
      transform: g.transform,
      transformInverse: g.transformInverse,
      rotation: g.rotation,
    };
    const content = contentPatch(shape, rotate(delta, c));
    if (content !== undefined) patch.content = content;
    return withBox(shape, patch);
  }
  const patch = transformShape(shape, rotate(delta, c));
  // Penpot adds the delta to the stored rotation instead of re-deriving it.
  patch.rotation = normalizeRotation((shape.rotation ?? 0) + delta);
  return patch;
}

/** Set the absolute rotation, turning around the shape's centre. */
export function setShapeRotation(shape: StoredGeometry, rotation: number): GeometryPatch {
  return rotateShape(shape, rotation - (shape.rotation ?? 0));
}

/** Mirror horizontally/vertically around the shape's centre (Penpot flip-horizontal/vertical). */
export function flipShape(shape: StoredGeometry, axis: 'x' | 'y'): GeometryPatch {
  const c = pointsCenter(storedPoints(shape));
  return transformShape(shape, scale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1, c));
}

/** The matrix Penpot uses to draw the shape: T(c)·transform·T(−c), c = selrect centre. */
export function shapeRenderMatrix(shape: StoredGeometry): Matrix {
  return around(shape.transform ?? identity(), rectCenter(shape.selrect));
}

/** Map a point in the shape's unrotated (selrect) space to page space. */
export function localToPage(shape: StoredGeometry, p: Point): Point {
  return applyToPoint(shapeRenderMatrix(shape), p);
}
