import type { PickedComputedStyle } from '../types';
import { parsePx } from '../build/css';

/**
 * Penpot frame layout fields, as Penpot stores them (`layout`, `layoutGap`
 * object, …; see penpot-model `layoutAttrs`). Shared by flex and grid.
 */
export interface FrameLayoutFields {
  layout: 'flex' | 'grid';
  layoutFlexDir?: 'row' | 'row-reverse' | 'column' | 'column-reverse';
  layoutGridDir?: 'row' | 'column';
  layoutGap: { rowGap: number; columnGap: number };
  layoutGapType: 'simple' | 'multiple';
  layoutWrapType?: 'wrap' | 'nowrap';
  layoutPadding: { p1: number; p2: number; p3: number; p4: number };
  layoutPaddingType: 'simple' | 'multiple';
  layoutJustifyContent: string;
  layoutAlignItems: string;
  layoutAlignContent: string;
  layoutJustifyItems?: string;
}

const FLEX_DIR: Record<string, NonNullable<FrameLayoutFields['layoutFlexDir']>> = {
  row: 'row',
  column: 'column',
  'row-reverse': 'row-reverse',
  'column-reverse': 'column-reverse',
};

/** CSS `align-items` / `justify-items` / `align-self` → Penpot (start/end/center/stretch). */
export const ALIGN_ITEMS: Record<string, string> = {
  'flex-start': 'start',
  start: 'start',
  'self-start': 'start',
  left: 'start',
  center: 'center',
  'flex-end': 'end',
  end: 'end',
  'self-end': 'end',
  right: 'end',
  stretch: 'stretch',
  normal: 'stretch',
  baseline: 'start',
  'first baseline': 'start',
  'last baseline': 'end',
};

/** CSS `justify-content` / `align-content` → Penpot. */
export const JUSTIFY_CONTENT: Record<string, string> = {
  'flex-start': 'start',
  start: 'start',
  left: 'start',
  center: 'center',
  'flex-end': 'end',
  end: 'end',
  right: 'end',
  stretch: 'stretch',
  'space-between': 'space-between',
  'space-around': 'space-around',
  'space-evenly': 'space-evenly',
  normal: 'start',
};

export function isFlex(style: PickedComputedStyle): boolean {
  return style.display === 'flex' || style.display === 'inline-flex';
}

export function isGrid(style: PickedComputedStyle): boolean {
  return style.display === 'grid' || style.display === 'inline-grid';
}

/**
 * Padding + border, per side. Penpot strokes take no room, so the CSS border
 * belongs in the layout padding for children to stay where Chromium put them.
 */
export function layoutPadding(style: PickedComputedStyle): FrameLayoutFields['layoutPadding'] {
  const [bt, br, bb, bl] = borderWidths(style);
  const pad = (p: string | undefined) => parsePx(p ?? '') ?? 0;
  return {
    p1: pad(style.paddingTop) + bt,
    p2: pad(style.paddingRight) + br,
    p3: pad(style.paddingBottom) + bb,
    p4: pad(style.paddingLeft) + bl,
  };
}

/**
 * CSS border width per side, top right bottom left (0 where the side is not
 * drawn: style `none` / `hidden`; a side without its own style reads the
 * top one). The one border reader of the package.
 */
export function borderWidths(style: PickedComputedStyle): [number, number, number, number] {
  const css = style as unknown as Record<string, string | undefined>;
  return (['Top', 'Right', 'Bottom', 'Left'] as const).map((s) => {
    const bs = css[`border${s}Style`] ?? style.borderTopStyle;
    return bs === 'none' || bs === 'hidden' ? 0 : (parsePx(css[`border${s}Width`] ?? '') ?? 0);
  }) as [number, number, number, number];
}

/**
 * The stored padding of a layout board with a border: the padding as
 * written. Chromium lays the content out inside padding + border, but a
 * Penpot designer's inner stroke takes no room, and the authored value is
 * what spacing tokens and `link-matching` know. Mutates `shape`; returns the
 * widest border taken out (0 = nothing changed).
 */
export function paddingAsWritten(
  shape: Record<string, unknown>,
  style: PickedComputedStyle,
): number {
  const pad = shape['layoutPadding'] as Record<'p1' | 'p2' | 'p3' | 'p4', number> | undefined;
  if (!pad) return 0;
  const b = borderWidths(style);
  if (b.every((w) => !(w > 0))) return 0;
  (['p1', 'p2', 'p3', 'p4'] as const).forEach((k, i) => {
    pad[k] = Math.max(0, Math.round(((pad[k] ?? 0) - b[i]!) * 100) / 100);
  });
  const vals = [pad.p1, pad.p2, pad.p3, pad.p4];
  shape['layoutPaddingType'] = vals.every((v) => v === vals[0]) ? 'simple' : 'multiple';
  return Math.max(...b);
}

/** Fields shared by flex and grid containers: gaps, padding, alignment. */
export function commonLayoutFields(
  style: PickedComputedStyle,
  warnings: string[],
): Omit<FrameLayoutFields, 'layout'> {
  const pad = layoutPadding(style);
  const rowGap = Math.max(0, parsePx(style.rowGap) ?? 0);
  const columnGap = Math.max(0, parsePx(style.columnGap) ?? 0);
  const alignItems = ALIGN_ITEMS[style.alignItems] ?? 'stretch';
  if (style.alignItems && !(style.alignItems in ALIGN_ITEMS)) {
    warnings.push(`align-items "${style.alignItems}" is not supported; using stretch`);
  } else if (style.alignItems?.includes('baseline')) {
    warnings.push('align-items: baseline is not supported by Penpot; using start');
  }
  const justify = JUSTIFY_CONTENT[style.justifyContent] ?? 'start';
  if (style.justifyContent && !(style.justifyContent in JUSTIFY_CONTENT)) {
    warnings.push(`justify-content "${style.justifyContent}" is not supported; using start`);
  }
  const alignContent =
    !style.alignContent || style.alignContent === 'normal'
      ? 'stretch'
      : (JUSTIFY_CONTENT[style.alignContent] ?? 'stretch');
  return {
    layoutGap: { rowGap, columnGap },
    layoutGapType: rowGap === columnGap ? 'simple' : 'multiple',
    layoutPadding: pad,
    layoutPaddingType:
      pad.p1 === pad.p2 && pad.p2 === pad.p3 && pad.p3 === pad.p4 ? 'simple' : 'multiple',
    layoutJustifyContent: justify,
    layoutAlignItems: alignItems,
    layoutAlignContent: alignContent,
  };
}

/** Penpot frame layout fields for a CSS flex container, or null if it isn't one. */
export function flexLayoutFromComputed(
  style: PickedComputedStyle,
  warnings: string[] = [],
  /** The in-flow items as measured, in DOM order (for a lone item's packing). */
  items?: readonly FlexItemBox[],
): FrameLayoutFields | null {
  if (!isFlex(style)) return null;
  const css = FLEX_DIR[style.flexDirection] ?? 'row';
  const rtl = style.direction === 'rtl';
  const wrap = style.flexWrap ?? 'nowrap';
  if (wrap === 'wrap-reverse')
    warnings.push('flex-wrap: wrap-reverse is not supported; using wrap');
  // Penpot has no writing direction: an rtl row runs right to left, as a
  // row-reverse does, and the other way round. Wrapping, a reversed flow
  // stays a plain row / column whose children are ordered line by line as
  // the browser drew them (`flexOrderedByLines`): Penpot reverses the whole
  // list, which would put the last items on the first line.
  const reversed = css.startsWith('row')
    ? rtl !== (css === 'row-reverse')
    : css.endsWith('reverse');
  const axis = css.startsWith('row') ? 'row' : 'column';
  const dir = flexOrderedByLines(style) ? axis : reversed ? (`${axis}-reverse` as const) : axis;
  const common = commonLayoutFields(style, warnings);
  common.layoutJustifyContent = physicalJustify(style.justifyContent, css, rtl, common);
  // CSS space-between with one item falls back to flex-start: the main
  // start, the far edge of a reversed flow; Penpot packs it at its start
  // (left / top) whatever the direction
  if ((style.justifyContent ?? '').replace(/^(safe|unsafe)\s+/, '') === 'space-between' && items) {
    if (items.length === 1)
      common.layoutJustifyContent = physicalJustify('flex-start', css, rtl, common);
    else if (flexOrderedByLines(style)) {
      const lines = flexLines(style, items);
      if (lines.length > 1 && lines.some((l) => l.length === 1))
        warnings.push(
          `justify-content: space-between, a line with one item: CSS packs it at the flow start (${axis === 'row' ? 'right' : 'bottom'}), Penpot at the ${axis === 'row' ? 'left' : 'top'} (one justify for every line)`,
        );
    }
  }
  // Penpot spaces space-around / -evenly items from the free space alone and
  // takes the gap as a minimum (`add-line-spacing`); CSS adds the gap between
  // them: no mapping matches while the gap is > 0 (each item is off by less
  // than the gap)
  const justifyKw = (style.justifyContent ?? '').replace(/^(safe|unsafe)\s+/, '');
  const mainGap = parsePx(axis === 'row' ? style.columnGap : style.rowGap) ?? 0;
  if (
    (justifyKw === 'space-around' || justifyKw === 'space-evenly') &&
    mainGap > 0 &&
    (items?.length ?? 2) > 1
  )
    warnings.push(
      `justify-content: ${justifyKw} with a ${mainGap}px gap: Penpot spaces the items evenly and takes the gap as a minimum only, so they sit up to ${mainGap}px off the browser's places (a 0 gap matches)`,
    );
  if (rtl && axis === 'column') {
    // an rtl column's cross start is the right edge, and its lines run right to left
    common.layoutAlignItems = mirrorAlign(common.layoutAlignItems);
    if (wrap !== 'nowrap') {
      common.layoutAlignContent = mirrorAlign(common.layoutAlignContent);
      warnings.push(
        'a wrapping rtl column: Penpot stacks its columns from the left (the first column is the leftmost)',
      );
    }
  }
  return {
    layout: 'flex',
    layoutFlexDir: dir,
    layoutWrapType: wrap === 'nowrap' ? 'nowrap' : 'wrap',
    ...common,
  };
}

/**
 * CSS `justify-content` → Penpot, by the physical edge it packs to. Penpot's
 * `start` is always the left / top edge (its reverse directions only reverse
 * the order, `layout_data.cljc`), so the keyword is resolved as CSS does:
 * `flex-start` / `normal` at the main start (the right of a
 * row-reverse or rtl row, the bottom of a column-reverse); `start` / `end`
 * by the writing direction only (the right of an rtl row, never flipped by
 * a reverse); `left` / `right` physical in a row, `start` in a column.
 */
export function physicalJustify(
  value: string | undefined,
  css: NonNullable<FrameLayoutFields['layoutFlexDir']>,
  rtl: boolean,
  common: { layoutJustifyContent: string },
): string {
  const v = (value ?? 'normal').replace(/^(safe|unsafe)\s+/, '');
  const row = css.startsWith('row');
  // the physical "far" side: right (row) / bottom (column)
  const mainStartFar = row ? rtl !== (css === 'row-reverse') : css === 'column-reverse';
  const inlineStartFar = row && rtl;
  const side = (far: boolean) => (far ? 'end' : 'start');
  switch (v) {
    case 'flex-start':
    case 'normal':
      return side(mainStartFar);
    case 'flex-end':
      return side(!mainStartFar);
    case 'start':
      return side(inlineStartFar);
    case 'end':
      return side(!inlineStartFar);
    case 'left':
      return 'start';
    case 'right':
      return row ? 'end' : 'start';
    default:
      return common.layoutJustifyContent;
  }
}

/**
 * A wrapping flex board whose items run right to left (an rtl row, a ltr
 * row-reverse) or bottom to top (a column-reverse): Penpot would reverse
 * the whole list (the first line would hold the last items), so it is
 * stored as a plain row / column with its children ordered as the browser
 * drew them, line by line (`linesInVisualOrder`). (An rtl column's lines
 * run right to left: Penpot stacks them from the left, warned.)
 */
export function flexOrderedByLines(style: PickedComputedStyle): boolean {
  if (!isFlex(style) || !style.flexWrap || style.flexWrap === 'nowrap') return false;
  const css = style.flexDirection ?? 'row';
  const rtl = style.direction === 'rtl';
  return css.startsWith('row') ? rtl !== (css === 'row-reverse') : css.endsWith('reverse');
}

/**
 * The in-flow items of a `flexOrderedByLines` board in visual order: lines
 * by their cross position (top / left first), each line's items by their
 * main position (left / top first). Lines are found in flow order (DOM
 * order): an item that does not continue the flow's direction starts one.
 */
export function linesInVisualOrder<T extends FlexItemBox>(
  style: PickedComputedStyle,
  items: readonly T[],
): T[] {
  const row = (style.flexDirection ?? 'row').startsWith('row');
  const lo = (r: T['rect']) => (row ? r.x : r.y);
  const cross = (line: T[]) => Math.min(...line.map((i) => (row ? i.rect.y : i.rect.x)));
  return flexLines(style, items)
    .sort((a, b) => cross(a) - cross(b))
    .flatMap((line) => [...line].sort((a, b) => lo(a.rect) - lo(b.rect)));
}

export interface FlexItemBox {
  rect: { x: number; y: number; width: number; height: number };
}

/**
 * The lines of a wrapping flex board, in flow order, each in flow order:
 * an item that does not continue the flow's direction starts a line.
 */
export function flexLines<T extends FlexItemBox>(
  style: PickedComputedStyle,
  items: readonly T[],
): T[][] {
  const row = (style.flexDirection ?? 'row').startsWith('row');
  const css = style.flexDirection ?? 'row';
  const back = row
    ? (style.direction === 'rtl') !== (css === 'row-reverse')
    : css.endsWith('reverse');
  const lo = (r: T['rect']) => (row ? r.x : r.y);
  const hi = (r: T['rect']) => (row ? r.x + r.width : r.y + r.height);
  const lines: T[][] = [];
  let prev: T | undefined;
  for (const it of items) {
    // continuing: the next item sits further along the flow (with ½px slack)
    const continues =
      prev && (back ? hi(it.rect) <= lo(prev.rect) + 0.5 : lo(it.rect) >= hi(prev.rect) - 0.5);
    if (continues) lines[lines.length - 1]!.push(it);
    else lines.push([it]);
    prev = it;
  }
  return lines;
}

/**
 * Penpot stores flex children so that, for `row`/`column`, the LAST of
 * `shapes` is the first item on the main axis (`layout_data.cljc`:
 * `(cond->> children (not reverse?) reverse)`), and for the `-reverse`
 * directions `shapes[0]` is the item nearest the left/top edge. Checked on
 * real files (converter fixtures: `row` children have descending x,
 * `row-reverse` ascending). CSS visual order is DOM order for `row` and
 * reversed DOM order for `row-reverse`, so both cases come out as the DOM
 * order reversed.
 */
export function flexChildrenReversed(_style: PickedComputedStyle): boolean {
  return true;
}

/** start ↔ end (an rtl column's cross axis runs right to left). */
export function mirrorAlign<T extends string | undefined>(v: T): T {
  return (v === 'start' ? 'end' : v === 'end' ? 'start' : v) as T;
}
