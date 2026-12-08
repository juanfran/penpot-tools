/**
 * Boolean shapes (`type: 'bool'`).
 *
 * What Penpot needs (schema `schema:bool-attrs` in
 * `common/src/app/common/types/shape.cljc`): `boolType`, `shapes` (child ids,
 * like a group) and `content` (required, may be empty). A `reg-objects`
 * change naming the bool makes the backend run `update-bool-shape`
 * (`common/src/app/common/files/changes.cljc`, `types/path.cljc`), which
 * recomputes `content`, `selrect` and `points` from the visible children;
 * `boolShapeContent` + `pathShapeGeometry` (`path/shape-to-path.ts`) compute
 * the same locally, so a plan can carry the real content and the local
 * replica stays exact.
 *
 * Recipe for `update-file`:
 *   1. add-obj the bool (content and geometry from `boolShapeContent` /
 *      `pathShapeGeometry` over its children-to-be);
 *   2. mov-objects / add-obj the children with `parentId` = the bool id;
 *   3. `{ type: 'reg-objects', pageId, shapes: [boolId] }`.
 * Any later edit of a child needs another `reg-objects` for the bool.
 */
export const BOOL_TYPES = ['union', 'difference', 'intersection', 'exclude'] as const;
export type BoolType = (typeof BOOL_TYPES)[number];
