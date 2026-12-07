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
): FrameLayoutFields | null {
  if (!isFlex(style)) return null;
  const css = FLEX_DIR[style.flexDirection] ?? 'row';
  const rtl = style.direction === 'rtl';
  // Penpot has no writing direction: an rtl row runs right to left, as a
  // row-reverse does (its start is the right edge), and the other way round;
  // an rtl column's cross start is the right edge.
  const dir = rtl && css.startsWith('row') ? (css === 'row' ? 'row-reverse' : 'row') : css;
  const wrap = style.flexWrap ?? 'nowrap';
  if (wrap === 'wrap-reverse')
    warnings.push('flex-wrap: wrap-reverse is not supported; using wrap');
  const common = commonLayoutFields(style, warnings);
  if (rtl && dir.startsWith('column'))
    common.layoutAlignItems = mirrorAlign(common.layoutAlignItems);
  // Penpot's reverse directions only reverse the order (`layout_data.cljc`):
  // `start` stays the left / top edge, where CSS's main start is the right
  // (a row-reverse, an rtl row) / bottom (a column-reverse).
  if (dir.endsWith('reverse'))
    common.layoutJustifyContent = mirrorAlign(common.layoutJustifyContent);
  return {
    layout: 'flex',
    layoutFlexDir: dir,
    layoutWrapType: wrap === 'nowrap' ? 'nowrap' : 'wrap',
    ...common,
  };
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
