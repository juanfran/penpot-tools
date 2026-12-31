import type { Shape, Uuid } from '../penpot.types';

/** Returns true if the shape has an ordered list of child IDs. */
function hasShapes(shape: Shape): shape is Shape & { shapes: Uuid[] } {
  return 'shapes' in shape && Array.isArray((shape as Shape & { shapes?: unknown }).shapes);
}

/**
 * Returns the direct children of `shape` looked up from the flat `objects`
 * map, in the z-order defined by the shape's `shapes` array.
 * Shapes whose ID is not present in `objects` are silently skipped.
 */
export function getChildren(shape: Shape, objects: Record<string, Shape>): Shape[] {
  if (!hasShapes(shape)) return [];
  return shape.shapes.reduce<Shape[]>((acc, id) => {
    const child = objects[id];
    if (child !== undefined) acc.push(child);
    return acc;
  }, []);
}

/**
 * The page's root frame: the shape whose `parentId` is its own `id`.
 *
 * @throws {Error} if no root shape can be found.
 */
export function findRoot(objects: Record<string, Shape>): Shape {
  const root = Object.values(objects).find((s) => s.parentId === s.id);
  if (root === undefined) throw new Error('No root shape found');
  return root;
}
