import { identity } from './matrix.ts';
import { pointsToSelrect, makeSelrect, rectToPoints } from './rect.ts';
import type { PathGeometry } from './shape-geometry.ts';
import type { PathSegment } from './path/types.ts';
import type { Point } from './types.ts';

/**
 * Boolean shapes (`type: 'bool'`).
 *
 * What Penpot needs (schema `schema:bool-attrs` in
 * `common/src/app/common/types/shape.cljc`): `boolType`, `shapes` (child ids,
 * like a group) and `content` (required, may be empty). The resulting path is
 * NOT computed here: the backend computes it. A `reg-objects` change naming
 * the bool makes the backend run `update-bool-shape`
 * (`common/src/app/common/files/changes.cljc`, `types/path.cljc`), which
 * recomputes `content`, `selrect` and `points` from the visible children.
 *
 * Recipe for `update-file`:
 *   1. add-obj the bool with `boolPlaceholder(children)` (empty content);
 *   2. add-obj each child with `parentId` = the bool id;
 *   3. `{ type: 'reg-objects', pageId, shapes: [boolId] }`.
 * Any later edit of a child needs another `reg-objects` for the bool.
 * Verified against Penpot 2.x devenv (`scripts/conformance.mts`).
 */

export const BOOL_TYPES = ['union', 'difference', 'intersection', 'exclude'] as const;
export type BoolType = (typeof BOOL_TYPES)[number];

export interface BoolPlaceholder extends PathGeometry {
  content: PathSegment[];
}

/**
 * Geometry to send when creating a bool before `reg-objects` replaces it:
 * the union box of the children (good enough for selection until then) and
 * an empty content.
 */
export function boolPlaceholder(
  children: ReadonlyArray<{ points: readonly Point[] }>,
): BoolPlaceholder {
  const selrect =
    pointsToSelrect(children.flatMap((c) => c.points)) ?? makeSelrect(0, 0, 0.01, 0.01);
  return {
    rotation: 0,
    flipX: false,
    flipY: false,
    selrect,
    points: rectToPoints(selrect),
    transform: identity(),
    transformInverse: identity(),
    content: [],
  };
}
