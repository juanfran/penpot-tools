import type { ShapeCommon, FrameShape, LayoutItemAlignSelf } from '../../penpot.types';
import { mergeStyles } from '../utils/style';
import { decl } from '../decl';
import { shapeBox } from '../utils/geometry';

export function layoutItemSizingStyle(
  shape: ShapeCommon,
  parent: FrameShape,
  parentWraps = false,
): string {
  const isRowDir =
    parent.layoutFlexDir === 'row' ||
    parent.layoutFlexDir === 'row-reverse' ||
    parent.layoutFlexDir === undefined;

  const hSizing = shape.layoutItemHSizing;
  const vSizing = shape.layoutItemVSizing;

  // Path shapes carry geometry in `selrect` and leave `width`/`height` null.
  // Fall back to selrect so flex sizing doesn't collapse them to 0.
  const { width: w, height: h } = shapeBox(shape);

  const parts: string[] = [];
  let hIsExplicit = false;
  let vIsExplicit = false;

  if (hSizing === 'fill') {
    // Main axis (row → h-fill): flex: 1 to grow within the flow.
    // Cross axis (column → h-fill): explicit px to prevent content overflow
    // from inflating the flex container's cross-axis size.
    parts.push(isRowDir ? decl.flex('1') : decl.width(w));
  } else if (hSizing !== 'auto') {
    parts.push(decl.width(w));
    hIsExplicit = true;
  }

  if (vSizing === 'fill') {
    // Cross axis on a wrapping row needs explicit px: `height: 100%` resolves
    // to the parent's inner height, not the per-line height, so the child
    // would inflate well beyond the wrapped row Penpot laid it on.
    if (isRowDir) {
      parts.push(parentWraps ? decl.height(h) : decl.height('100%'));
    } else {
      parts.push(decl.flex('1'));
    }
  } else if (vSizing !== 'auto') {
    parts.push(decl.height(h));
    vIsExplicit = true;
  }

  // Fix-sized children should not shrink on the main axis. Without this,
  // an item with `width: 36px` + `margin: 30px` inside a flex-row with a
  // 36px content area (padding 30 on a 96 container) hits −60px free space
  // and the default `flex-shrink: 1` collapses the item to min-content (0),
  // making it invisible.
  const mainExplicit = isRowDir ? hIsExplicit : vIsExplicit;
  if (mainExplicit) parts.push(decl.flexShrink(0));

  return parts.join(' ');
}

export function layoutItemMarginStyle(shape: ShapeCommon): string {
  const margin = shape.layoutItemMargin;
  if (!margin) return '';

  // Penpot reads a `simple` margin as vertical m1 + horizontal m2
  // (`child-margins`: [m1 m2 m1 m2]); m3/m4 only count when `multiple`.
  const simple = shape.layoutItemMarginType !== 'multiple';
  const m1 = margin.m1 ?? 0;
  const m2 = margin.m2 ?? 0;
  const m3 = simple ? m1 : (margin.m3 ?? 0);
  const m4 = simple ? m2 : (margin.m4 ?? 0);

  if (m1 === m2 && m2 === m3 && m3 === m4) {
    return decl.margin(m1);
  }

  return decl.margin([m1, m2, m3, m4]);
}

const ALIGN_SELF_VALUE: Record<LayoutItemAlignSelf, Parameters<typeof decl.alignSelf>[0]> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};

export function layoutItemAlignSelfStyle(shape: ShapeCommon): string {
  if (shape.layoutItemAlignSelf === undefined) return '';
  return decl.alignSelf(ALIGN_SELF_VALUE[shape.layoutItemAlignSelf]);
}

export function layoutItemMinMaxStyle(shape: ShapeCommon): string {
  // Penpot only applies layoutItemMin*/Max* when the axis grows/shrinks
  // (sizing = fill / auto). For a fix axis the size is explicit and min/max
  // are stale data — emitting them would let min-width / min-height override
  // the declared width / height in CSS.
  const hFixed = shape.layoutItemHSizing === undefined || shape.layoutItemHSizing === 'fix';
  const vFixed = shape.layoutItemVSizing === undefined || shape.layoutItemVSizing === 'fix';

  const parts: string[] = [];
  if (!hFixed) {
    if (shape.layoutItemMinW !== undefined) parts.push(decl.minWidth(shape.layoutItemMinW));
    if (shape.layoutItemMaxW !== undefined) parts.push(decl.maxWidth(shape.layoutItemMaxW));
  }
  if (!vFixed) {
    if (shape.layoutItemMinH !== undefined) parts.push(decl.minHeight(shape.layoutItemMinH));
    if (shape.layoutItemMaxH !== undefined) parts.push(decl.maxHeight(shape.layoutItemMaxH));
  }
  return parts.join(' ');
}

export function layoutItemZIndexStyle(shape: ShapeCommon): string {
  if (shape.layoutItemZIndex === undefined || shape.layoutItemZIndex === 0) return '';
  return decl.zIndex(shape.layoutItemZIndex);
}

export function layoutItemAbsoluteStyle(shape: ShapeCommon, offsetX = 0, offsetY = 0): string {
  if (!shape.layoutItemAbsolute) return '';
  const box = shapeBox(shape);
  return mergeStyles(
    decl.position('absolute'),
    decl.left(box.x - offsetX),
    decl.top(box.y - offsetY),
  );
}
