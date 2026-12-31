/**
 * Swaps in the 2.21 format: a nested copy is swapped (`swap-group`) while its
 * component is not the one of the main's child its `shapeRef` names, its
 * position. Spec: Penpot 2.21 `take-position` (types/file.cljc).
 */
import type { ReplicaFile, Uuid } from '../types.ts';
import type { PlanBuilder } from './builder.ts';
import {
  findRefShape,
  getChildrenIds,
  hasSwapGroup,
  SWAP_GROUP,
  touchedOf,
  type RefShape,
  type ShapeRecord,
} from './model.ts';

const sameComponent = (a: ShapeRecord | undefined, b: ShapeRecord | undefined) =>
  a?.componentId === b?.componentId && a?.componentFile === b?.componentFile;

export const CONSTRAINT_ATTRS: readonly string[] = ['constraintsH', 'constraintsV', 'fixedScroll'];

/** Points `id` at `ref`, as a swapped copy or as a plain copy of it. */
export function setSwapRef(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  ref: Uuid,
  swapped: boolean,
): void {
  b.setAttrs(pageId, id, { shapeRef: ref }, { ignoreTouched: true });
  const s = b.shape(pageId, id);
  if (hasSwapGroup(s) === swapped) return;
  const touched = swapped
    ? [...touchedOf(s), SWAP_GROUP]
    : touchedOf(s).filter((g) => g !== SWAP_GROUP);
  b.ops(pageId, id, [{ type: 'set-touched', touched: touched.length ? touched : null }]);
}

/**
 * The copy head `headId` takes the position `refId` (`position`: that shape,
 * when it can be reached). Of its component, it is a plain copy of it and its
 * layers copy the ones under it; of another, it is swapped and its layers go
 * on copying its own component's.
 */
export function takePosition(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  refId: Uuid,
  position: RefShape | undefined,
): void {
  const swapped = !position || !sameComponent(position.shape, b.shape(pageId, headId));
  setSwapRef(b, pageId, headId, refId, swapped);
  if (swapped) return;
  const layers = getChildrenIds(b.objects(pageId), headId);
  const mains = new Set(layers.map((id) => b.shape(pageId, id)?.shapeRef));
  const { objects } = position.container;
  /** The main's layer a layer copies → the layer under the position that copies it too. */
  const under = new Map<unknown, ShapeRecord>();
  for (const id of getChildrenIds(objects, position.shape.id as Uuid)) {
    let cur = { objects, shape: objects[id]! };
    for (let i = 0; i < 16 && !mains.has(cur.shape.id); i++) {
      const ref = findRefShape(libs, cur.objects, cur.shape);
      if (!ref) break;
      cur = { objects: ref.container.objects, shape: ref.shape };
    }
    under.set(cur.shape.id, objects[id]!);
  }
  for (const id of layers) {
    const s = b.shape(pageId, id)!;
    const to = under.get(s.shapeRef);
    if (to) setSwapRef(b, pageId, id, to.id as Uuid, hasSwapGroup(s) && !sameComponent(s, to));
  }
}

/**
 * The constraints of a nested copy are the ones of its position: its own
 * component's main says nothing about where it sits (Penpot 2.21
 * `generate-sync-swap-constraints`, `generate-take-placement`).
 */
export function takeConstraints(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  position: ShapeRecord,
): void {
  if (touchedOf(b.shape(pageId, id)).includes('constraints-group')) return;
  const attrs = CONSTRAINT_ATTRS.map((k) => [k, position[k]]);
  b.setAttrs(pageId, id, Object.fromEntries(attrs), { ignoreTouched: true });
}
