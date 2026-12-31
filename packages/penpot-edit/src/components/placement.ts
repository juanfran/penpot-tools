/**
 * Where a sync puts a main's layer in a copy that is turned or flipped, whole
 * or layer by layer. Spec: Penpot `reposition-shape` (2.19, 2.20) and, for the
 * flips 2.21 overrides apart from the geometry, `framed-root`,
 * `mirrored-on-own-axes` and `relative-flip-difference`
 * (logic/libraries.cljc).
 */
import {
  invert,
  multiply,
  transformShape,
  translate,
  type Matrix,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import { centerOf, ownMirror } from '../ops/geometry.ts';
import { scaleContent, scaledContentScale } from '../ops/scale-content.ts';
import { movedShape, selrectXY } from './geometry.ts';
import { isSwapped, touchedOf, type Rec, type ShapeRecord } from './model.ts';

/** Horizontal, vertical. */
export type Flips = readonly [boolean, boolean];
const NONE: Flips = [false, false];

const linear = (s: ShapeRecord | undefined): Matrix => {
  const t = s?.['transform'] as Matrix | undefined;
  return t ? { ...t, e: 0, f: 0 } : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
};

/** A group takes its box from its children: its mirror is only in its transform. */
export function flipsOf(s: ShapeRecord): Flips {
  if (s.type !== 'group') return [!!s['flipX'], !!s['flipY']];
  const t = linear(s);
  return [t.a * t.d - t.b * t.c < 0, false];
}

export const flipDifference = (a: Flips, b: Flips): Flips => [a[0] !== b[0], a[1] !== b[1]];
/** For a layer that owns its turn: apart on both axes is a half turn, its own. */
export const ownTurnDifference = (d: Flips): Flips => (d[0] && d[1] ? NONE : d);

/** `shape` through the page matrix `m`, a text's glyphs along with its box. */
export function turned(shape: ShapeRecord, m: Matrix): ShapeRecord {
  const patch = transformShape(shape as unknown as StoredGeometry, m);
  const out = { ...shape, ...patch } as ShapeRecord;
  const pd = shape['positionData'];
  if (Array.isArray(pd)) {
    const [from, to] = [selrectXY(shape), selrectXY(out)];
    out['positionData'] = (pd as Rec[]).map((e) => ({
      ...e,
      x: Number(e['x']) + to.x - from.x,
      y: Number(e['y']) + to.y - from.y,
    })) as never;
  }
  return out;
}

/** The mirror of `shape` on its own axes, around its centre. */
export function mirrorOf(shape: ShapeRecord, [x, y]: Flips): Matrix {
  const none = translate(0, 0);
  return multiply(x ? ownMirror(shape, 'x') : none, y ? ownMirror(shape, 'y') : none);
}

export const mirrored = (shape: ShapeRecord, d: Flips): ShapeRecord =>
  d[0] || d[1] ? turned(shape, mirrorOf(shape, d)) : shape;

/** How a copy's root carries its main: moved to `at`, then turned. */
export interface Frame {
  /** The main's layer it carries, when it is not the copy's root (`frameOn`). */
  main?: ShapeRecord;
  at: { x: number; y: number };
  turn?: Matrix;
  /** The flips the root ends with, against its main's. */
  flips: Flips;
}

/** The turn from the orientation of `from` to that of `to`, around `center`. */
function turnTo(
  from: ShapeRecord | undefined,
  to: ShapeRecord | undefined,
  center: { x: number; y: number },
): Matrix | undefined {
  const m = multiply(linear(to), invert(linear(from)) ?? linear(undefined));
  const unit = [m.a - 1, m.b, m.c, m.d - 1].every((v) => Math.abs(v) < 1e-6);
  return unit
    ? undefined
    : multiply(translate(center.x, center.y), m, translate(-center.x, -center.y));
}

/**
 * The frame of copy root `inst` over `main`. Its orientation is its own when it
 * overrides it (in 2.21 the turn and the flips each on its own), and always for
 * a swapped copy, which has the one of the copy around it.
 */
export function frameOf(inst: ShapeRecord, main: ShapeRecord, v221: boolean): Frame {
  const at = selrectXY(inst);
  const touched = touchedOf(inst);
  const geometry = touched.includes('geometry-group');
  const flip = v221 && touched.includes('flip-group');
  const from = selrectXY(main);
  const placed = movedShape(main, at.x - from.x, at.y - from.y);
  if (!geometry && !flip && !isSwapped(inst)) return { at, flips: NONE };
  let root = inst;
  if (v221 && geometry !== flip && !isSwapped(inst)) {
    const d = flipDifference(flipsOf(inst), flipsOf(main));
    root = geometry ? mirrored(inst, ownTurnDifference(d)) : mirrored(placed, d);
  }
  const turn = turnTo(main, root, centerOf(geometry ? inst : placed));
  return { at, ...(turn ? { turn } : {}), flips: flipDifference(flipsOf(root), flipsOf(main)) };
}

/** The frame that puts `main` exactly on `inst`, a copy's layer of its size that keeps its geometry. */
export function frameOn(inst: ShapeRecord, main: ShapeRecord): Frame {
  const turn = turnTo(main, inst, centerOf(inst));
  return {
    main,
    at: selrectXY(inst),
    ...(turn ? { turn } : {}),
    flips: flipDifference(flipsOf(inst), flipsOf(main)),
  };
}

/**
 * 2.21 (`main-in-parent-orientation`): a copy in a plain board or group takes
 * its main turned and flipped as that parent is against the main's, so a
 * parent turned or flipped whole is no override of the copies in it.
 */
export function frameInParent(
  inst: ShapeRecord,
  main: ShapeRecord,
  parent: ShapeRecord | undefined,
  mainParent: ShapeRecord | undefined,
): Frame {
  const own = !parent || parent.shapeRef || isSwapped(inst);
  const turn = own ? undefined : turnTo(mainParent, parent, centerOf(main));
  if (!turn) return frameOf(inst, main, true);
  const there = turned(main, turn);
  const frame = frameOf(inst, there, true);
  const from = selrectXY(main);
  const [dx, dy] = [frame.at.x - from.x, frame.at.y - from.y];
  const moved = multiply(translate(dx, dy), turn, translate(-dx, -dy));
  return {
    at: frame.at,
    turn: frame.turn ? multiply(frame.turn, moved) : moved,
    flips: flipDifference(frame.flips, flipDifference(flipsOf(there), flipsOf(main))),
  };
}

/** A nested copy back to its main (a reset), in the orientation of the copy around it. */
export function resetFrame(
  inst: ShapeRecord,
  main: ShapeRecord,
  parent: ShapeRecord | undefined,
  mainParent: ShapeRecord | undefined,
): Frame {
  const at = selrectXY(inst);
  const from = selrectXY(main);
  const turn = turnTo(mainParent, parent, centerOf(movedShape(main, at.x - from.x, at.y - from.y)));
  return { at, ...(turn ? { turn } : {}), flips: NONE };
}

export function inFrame(shape: ShapeRecord, main: ShapeRecord, frame: Frame): ShapeRecord {
  const from = selrectXY(main);
  const moved = movedShape(shape, frame.at.x - from.x, frame.at.y - from.y);
  return frame.turn ? turned(moved, frame.turn) : moved;
}

/**
 * How many times bigger a copy that keeps its geometry shows the content of
 * `main` (2.21, `placed-like`): the scale tool's factor, kept in both layers.
 */
export function contentFactor(inst: ShapeRecord, main: ShapeRecord): number {
  const f = Number(inst['contentScale'] ?? 1) / Number(main['contentScale'] ?? 1);
  return Math.abs(f - 1) < 1e-3 ? 1 : f;
}

/** `shape`, a main's layer in its place in the copy, with its content `f` times bigger. */
export function withContentScale(shape: ShapeRecord, f: number): ShapeRecord {
  if (f === 1) return shape;
  const { patch } = scaleContent(shape as Rec, f, selrectXY(shape), true);
  return {
    ...shape,
    ...patch,
    contentScale: scaledContentScale(shape as Rec, f) ?? undefined,
  } as ShapeRecord;
}
