/**
 * `align-items: stretch` on a flex board, as Penpot's two layouts read it.
 *
 * In both, `stretch` resizes nothing (only `fill` does) and places the items
 * at the cross start, like `start`. The CLJS layout (the SVG renderer: the
 * editor's default for a profile, `docs/write-engine.md` "Which layout the
 * editor runs") differs from `start` in two ways that CSS does not have
 * (`geom/shapes/flex_layout/positions.cljc` `get-child-position`,
 * `bounds.cljc` `child-layout-bound-points`; mirrored by penpot-edit's
 * `flex-cljs.ts`):
 *
 * - the cross-start margin of an item is not added (`v-start?` / `h-start?`
 *   are false), so a card with `margin: 12px` sits on the board's edge;
 * - a hugging board counts an item that is `fill` on any axis by its min size
 *   along the main axis only: across it counts 0.01 (plus margins), so a
 *   hugging row of `flex: 1` cards collapses to its padding and the cards to
 *   0.01 px.
 *
 * With `start` both layouts place and hug every such item as CSS does
 * (WASM: no difference at all), so a board that has one of those items is
 * imported with `start`. The editable markup states it (`align-items:
 * flex-start`, `align-self: stretch` on the `fill` items across), which draws
 * the same in a browser.
 */
type Rec = Record<string, unknown>;
type Margin = { m1?: number; m2?: number; m3?: number; m4?: number };

const isRow = (s: Rec) => String(s['layoutFlexDir'] ?? 'row').startsWith('row');

/** The item's cross-start margin, as either reading of the margin (simple / multiple) gives it. */
function crossStartMargin(item: Rec, row: boolean): number {
  const m = item['layoutItemMargin'] as Margin | undefined;
  if (!m) return 0;
  if (row) return m.m1 ?? 0;
  // CLJS reads a `simple` margin as [m1 m2 m1 m2] (left = m2), WASM as stored.
  return (m.m4 ?? 0) || (item['layoutItemMarginType'] === 'multiple' ? 0 : (m.m2 ?? 0));
}

/** Why `stretch` would not lay this item out as CSS in Penpot's CLJS layout, or null. */
export function stretchAlignQuirk(board: Rec, item: Rec): 'margin' | 'hug' | null {
  if (item['layoutItemAbsolute']) return null;
  const row = isRow(board);
  if (crossStartMargin(item, row) !== 0) return 'margin';
  const crossKey = row ? 'layoutItemVSizing' : 'layoutItemHSizing';
  const mainKey = row ? 'layoutItemHSizing' : 'layoutItemVSizing';
  if (board[crossKey] === 'auto' && item[mainKey] === 'fill' && item[crossKey] !== 'fill')
    return 'hug';
  return null;
}

/**
 * Flex boards with `layoutAlignItems: 'stretch'` (or none) holding an item
 * the CLJS layout would misplace or not hug → `'start'`. Mutates `shapes`;
 * returns the boards it changed.
 */
export function resolveStretchAlign(shapes: readonly Rec[]): Rec[] {
  const kids = new Map<unknown, Rec[]>();
  for (const s of shapes) {
    const list = kids.get(s['parentId']) ?? [];
    list.push(s);
    kids.set(s['parentId'], list);
  }
  const changed: Rec[] = [];
  for (const b of shapes) {
    if (b['type'] !== 'frame' || b['layout'] !== 'flex') continue;
    if ((b['layoutAlignItems'] ?? 'stretch') !== 'stretch') continue;
    const items = kids.get(b['id']) ?? [];
    if (!items.some((it) => stretchAlignQuirk(b, it))) continue;
    b['layoutAlignItems'] = 'start';
    changed.push(b);
  }
  return changed;
}
