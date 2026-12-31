/**
 * A main as large as a copy that keeps its size (2.21, `placed-like` and
 * `constraint-sized-main` of Penpot's logic/libraries.cljc): the layers of a
 * resized copy are no overrides, so a sync puts each one where the main's,
 * resized the same way through its constraints, would be.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { scale, transformShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { updateGroupSelrect } from '../apply/geometry.ts';
import { closeNum } from '../apply/touched.ts';
import { getParentIds } from '../apply/util.ts';
import { GeometryEdit } from '../ops/geometry.ts';
import type { Uuid } from '../types.ts';
import { selrectXY } from './geometry.ts';
import { childIds, touchedOf, type Objects, type ShapeRecord } from './model.ts';

interface Size {
  width: number;
  height: number;
}
export const sizeOf = (s: ShapeRecord): Size => s.selrect as unknown as Size;

const RESIZES_H = new Set<unknown>(['scale', 'leftright']);
const RESIZES_V = new Set<unknown>(['scale', 'topbottom']);

/**
 * `objects` with `main` and what it holds resized to `size`. `authored`: the
 * constraints a copy's layers have of their own, by the main's layer.
 * `factor`: the copy was scaled with its content that much, so every layer
 * grows with it before the constraints take the rest of the resize (Penpot
 * leaves it to the constraints alone: docs/penpot-deviations.md).
 */
export function sizedLike(
  objects: Objects,
  main: ShapeRecord,
  size: Size,
  authored: ReadonlyMap<Uuid, Partial<ShapeRecord>>,
  factor = 1,
): Objects {
  const own = sizeOf(main);
  if (factor === 1 && closeNum(own.width, size.width) && closeNum(own.height, size.height))
    return objects;
  // a page has thousands of layers and this changes a few: the rest are read through
  const out = Object.create(objects) as Objects;
  for (const [id, c] of authored) if (out[id]) out[id] = { ...out[id], ...c } as ShapeRecord;
  const groups: Uuid[] = [];
  const geo = new GeometryEdit({
    pageId: main.id as Uuid,
    v221: true,
    shape: (id) => out[id],
    need: (id) => out[id]!,
    children: (id) => childIds(out[id]).filter((c) => out[c]),
    ancestors: (id) => getParentIds(out, id),
    describe: String,
    warn: () => {},
    emit: (..._: Change[]) => {},
  });
  if (factor !== 1) {
    const m = scale(factor, factor, selrectXY(main));
    const grow = (id: Uuid) => {
      const s = out[id]!;
      out[id] = { ...s, ...transformShape(s as unknown as StoredGeometry, m) } as ShapeRecord;
      for (const c of childIds(s)) if (out[c]) grow(c);
    };
    grow(main.id as Uuid);
  }
  geo.resize(main.id as Uuid, size.width, size.height, 'top-left');
  const visit = (id: Uuid) => {
    const was = out[id]!;
    if (id !== main.id && was.type === 'group') groups.push(id);
    const now = geo.current(id);
    // a text resized with its board keeps how it grows
    if (now !== was) out[id] = { ...now, growType: was['growType'] } as ShapeRecord;
    for (const c of childIds(was)) if (out[c]) visit(c);
  };
  visit(main.id as Uuid);
  for (const id of groups.reverse()) {
    const group = structuredClone(out[id]!);
    updateGroupSelrect(
      group,
      childIds(group).flatMap((c) => (out[c] ? [out[c]] : [])),
    );
    out[id] = group;
  }
  return out;
}

/** The constraints the layers of `inst` override, by the main's layer. */
export function authoredConstraints(
  objects: Objects,
  inst: ShapeRecord,
): Map<Uuid, Partial<ShapeRecord>> {
  const out = new Map<Uuid, Partial<ShapeRecord>>();
  const visit = (id: Uuid) => {
    const s = objects[id];
    if (!s) return;
    if (s.shapeRef && touchedOf(s).includes('constraints-group'))
      out.set(s.shapeRef as Uuid, {
        ...(s['constraintsH'] ? { constraintsH: s['constraintsH'] } : {}),
        ...(s['constraintsV'] ? { constraintsV: s['constraintsV'] } : {}),
      });
    childIds(s).forEach(visit);
  };
  childIds(inst).forEach(visit);
  return out;
}

/**
 * The size of a copy in a plain board, on the axes its constraints tie to that
 * board: it follows the board's resizes, which are no override of it.
 */
export function constraintSize(
  inst: ShapeRecord,
  main: ShapeRecord,
  parent: ShapeRecord | undefined,
): Size | undefined {
  if (parent?.type !== 'frame' || parent.id === parent.parentId || parent.shapeRef) return;
  const h = RESIZES_H.has(inst['constraintsH']);
  const v = RESIZES_V.has(inst['constraintsV']);
  if (!h && !v) return undefined;
  return { width: sizeOf(h ? inst : main).width, height: sizeOf(v ? inst : main).height };
}

/**
 * A copy's layer whose own constraint ties its size to its board keeps the
 * geometry it shows: a constraint says how later resizes move it.
 */
export function constraintKept(
  inst: ShapeRecord,
  main: ShapeRecord,
  parent: ShapeRecord | undefined,
): boolean {
  return (
    !!parent?.shapeRef &&
    touchedOf(inst).includes('constraints-group') &&
    inst.componentId === main.componentId &&
    (RESIZES_H.has(inst['constraintsH']) || RESIZES_V.has(inst['constraintsV']))
  );
}
