import type { Shape, Uuid } from '@penpot-tools/converter/types';
import type { AddObjChange, Change } from '@penpot-tools/penpot-model';

export interface AddChangesOptions {
  /** Shapes added straight under their (existing) parent: the bundle roots. */
  rootIds?: readonly Uuid[];
  /**
   * Insertion index of the roots in their parent's `shapes`. Omitted =
   * appended, which Penpot paints on top of every sibling (`add-shape`:
   * `(conj shapes id)` when `index` is nil). Several roots are inserted in
   * order from that index.
   */
  index?: number;
}

/**
 * One `add-obj` per shape (a Penpot change adds a single shape), parents
 * before children (the input order).
 *
 * Layer order: a new parent is sent with its final `shapes` list, and
 * Penpot's `add-shape` keeps a list that already names the child, so the
 * children need no `index`. Only the roots, which land in an existing
 * parent, get one — and only when the caller asks for a position;
 * otherwise they are appended, i.e. on top.
 */
export function shapesToAddChanges(
  shapes: Shape[],
  pageId: Uuid,
  opts: AddChangesOptions = {},
): Change[] {
  const roots = new Set(opts.rootIds ?? []);
  let next = opts.index;
  return shapes.map((shape) => {
    const change: AddObjChange = {
      type: 'add-obj',
      id: shape.id,
      pageId,
      parentId: shape.parentId,
      frameId: shape.frameId,
      obj: shape,
    };
    if (roots.has(shape.id) && next !== undefined) change.index = next++;
    return change;
  });
}

export function regObjectsChange(pageId: Uuid, shapeIds: Uuid[]): Change {
  return { type: 'reg-objects', pageId, shapes: shapeIds };
}
