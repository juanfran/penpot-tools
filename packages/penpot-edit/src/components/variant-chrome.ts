/**
 * What Penpot gives a new variant container (`transform-in-variant` in
 * `frontend/src/app/main/data/workspace/variants.cljs`): 20px corners, a 2px
 * inner solid #bb97d8 stroke and, as a flex board, 30px padding and a 20px
 * column gap. The combine planner writes it; lint does not report these
 * values on a variant container (they are the editor's chrome, not design
 * decisions), while values the user changed are still checked.
 */
export const VARIANT_STROKE = {
  strokeAlignment: 'inner',
  strokeStyle: 'solid',
  strokeColor: '#bb97d8',
  strokeOpacity: 1,
  strokeWidth: 2,
} as const;

export const VARIANT_RADIUS = 20;
export const VARIANT_PADDING = 30;
export const VARIANT_GAP = { rowGap: 0, columnGap: 20 } as const;
