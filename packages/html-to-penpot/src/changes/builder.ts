import type { FileChange, Shape, Uuid } from '@penpot-tools/converter/types';

/**
 * Penpot's `update-file` change is `:add-obj` (singular) per shape. The
 * change carries the placement (`pageId`, `parentId`, `frameId`, optional
 * `index`) at the top level.
 */
interface AddObjChange {
  type: 'add-obj';
  id: Uuid;
  pageId: Uuid;
  parentId: Uuid;
  frameId: Uuid;
  obj: Shape;
  index?: number;
  ignoreTouched?: boolean;
}

interface RegObjectsChange {
  type: 'reg-objects';
  pageId: Uuid;
  shapes: Uuid[];
}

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
 * One `add-obj` per shape, parents before children (the input order).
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
): FileChange[] {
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
    return change as unknown as FileChange;
  });
}

export function regObjectsChange(pageId: Uuid, shapeIds: Uuid[]): FileChange {
  const change: RegObjectsChange = { type: 'reg-objects', pageId, shapes: shapeIds };
  return change as unknown as FileChange;
}
