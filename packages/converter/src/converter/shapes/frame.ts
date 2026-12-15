import type { FrameShape, Shape } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { tag } from '../utils/html';
import { mergeStyles } from '../utils/style';
import { baseStylesNoTransform } from '../visual/base';
import { fillsToOutput } from '../visual/fills';
import { solidStrokeToStyle } from '../visual/strokes';
import {
  combinedTransformStyle,
  ownParentTransform,
  parentFrameShift,
  resolvePositionOutput,
} from '../visual/position';
import { flexContainerStyle, flexSpacingStyle, frameWillWrap } from '../layout/flex';
import {
  layoutItemSizingStyle,
  layoutItemMarginStyle,
  layoutItemAlignSelfStyle,
  layoutItemMinMaxStyle,
  layoutItemZIndexStyle,
  layoutItemAbsoluteStyle,
} from '../layout/layout-item';
import { gridTracksToStyle, gridCellStyle, findCellForShape } from '../layout/grid';
import { decl } from '../decl';
import { renderShape } from './dispatch';
import { vectorContainerSvg } from './vector-svg';
import { shapeBox } from '../utils/geometry';
import { layoutItemOfPath } from '../utils/path-box';

function shadowBorderRadiusFromChildren(shape: FrameShape, children: Shape[]): string {
  if (!shape.shadow?.length) return '';

  const hasOwnRadius =
    (shape.r1 ?? 0) !== 0 ||
    (shape.r2 ?? 0) !== 0 ||
    (shape.r3 ?? 0) !== 0 ||
    (shape.r4 ?? 0) !== 0;
  if (hasOwnRadius) return '';

  const hasFill = (shape.fills ?? []).length > 0;
  const hasStroke = (shape.strokes ?? []).length > 0;
  if (hasFill || hasStroke) return '';

  for (const child of children) {
    if (child.hidden) continue;
    if (child.type !== 'rect' && child.type !== 'circle') continue;
    const childBox = shapeBox(child);
    if (childBox.width !== shape.width || childBox.height !== shape.height) continue;
    const r = child.r1 ?? 0;
    if (r === 0) continue;
    if ((child.r2 ?? 0) !== r || (child.r3 ?? 0) !== r || (child.r4 ?? 0) !== r) continue;
    return decl.borderRadius(r);
  }
  return '';
}

export function renderFrame(
  shape: FrameShape,
  children: Shape[],
  objects: Record<string, Shape>,
  ctx: ConverterContext,
): string {
  const asSvg = vectorContainerSvg(shape, children, objects, ctx);
  if (asSvg !== null) return asSvg;

  const isRoot = shape.parentId === shape.id;
  const rawLayout = (shape as unknown as { layout?: string }).layout;
  const isFlex = shape.layoutType === 'flex' || rawLayout === 'flex';
  const isGrid = shape.layoutType === 'grid' || rawLayout === 'grid';
  // A rotated / flipped board draws rotated: it emits its matrix (relative to
  // a transformed parent), and its children are laid out in its unrotated
  // frame (`_parentTransform`).
  const base = mergeStyles(baseStylesNoTransform(shape, ctx), combinedTransformStyle(shape, ctx));
  const childTransform = isRoot ? undefined : ownParentTransform(shape);
  const fills = fillsToOutput(shape.fills, ctx, shape.appliedTokens?.fill, shapeBox(shape));
  const clipStyle =
    shape.clipContent !== false && !shape.showContent ? decl.overflow('hidden') : '';
  const firstStroke = (shape.strokes ?? [])[0];
  const stroke = firstStroke
    ? solidStrokeToStyle(firstStroke, shape.appliedTokens?.strokeColor, ctx.tokens)
    : '';

  let positionStyle = '';
  if (isRoot) {
    positionStyle = mergeStyles(
      decl.position('relative'),
      decl.width(shape.width),
      decl.height(shape.height),
    );
  } else {
    positionStyle = resolvePositionOutput(shape, ctx);
  }

  let layoutStyle = '';
  if (isFlex) {
    layoutStyle = mergeStyles(
      flexContainerStyle(shape, children, ctx.inferWrapFromPositions),
      flexSpacingStyle(shape),
    );
  } else if (isGrid) {
    const spacing = flexSpacingStyle(shape);
    const colStyle = gridTracksToStyle(shape.layoutGridColumns ?? [], 'columns');
    const rowStyle = gridTracksToStyle(shape.layoutGridRows ?? [], 'rows');
    layoutStyle = mergeStyles(decl.display('grid'), colStyle, rowStyle, spacing);
  }

  const bgStyle = isRoot && ctx._pageBackground ? decl.backgroundColor(ctx._pageBackground) : '';

  const hasAbsoluteChild =
    (isFlex || isGrid) &&
    children.some((c) => (c as unknown as { layoutItemAbsolute?: boolean }).layoutItemAbsolute);

  // A plain frame with children acts as a containing block for its absolutely-positioned
  // children. When it's inside a flex/grid parent, positionStyle has no CSS position
  // (only width/height), leaving it as position: static which does not create a
  // containing block. Add position: relative in that case.
  const plainFrameNeedsRelative =
    !isFlex && !isGrid && !isRoot && children.length > 0 && ctx._parentIsLayout;

  // If the shape itself is layoutItemAbsolute, the layout-item style already emits
  // position: absolute, which creates a containing block. Adding position: relative
  // on top would override the absolute positioning and place the shape in flex flow.
  const needsContainingBlock =
    !shape.layoutItemAbsolute &&
    (plainFrameNeedsRelative || (hasAbsoluteChild && ctx._parentIsLayout));

  const extraPositionStyle = needsContainingBlock ? decl.position('relative') : '';

  // When a frame has a shadow but no border-radius of its own and is visually
  // transparent (no fills / strokes), CSS box-shadow renders a square shadow —
  // even though the visible content (inner rounded rects filling the frame)
  // has rounded corners. Propagate the inner rect's border-radius to the
  // frame so box-shadow follows the rounded shape. Combined with overflow:
  // hidden (default via clipContent), this also keeps the inner rects clipped
  // to the rounded shape.
  const shadowRadius = shadowBorderRadiusFromChildren(shape, children);

  const style = mergeStyles(
    positionStyle,
    extraPositionStyle,
    layoutStyle,
    base,
    shadowRadius,
    fills,
    stroke,
    clipStyle,
    bgStyle,
  );

  let inner: string;
  if (isFlex) {
    const flexDir = shape.layoutFlexDir;
    const isReverseDir = flexDir === 'row-reverse' || flexDir === 'column-reverse';
    const { x: frameOffsetX, y: frameOffsetY } = shapeBox(shape);
    const orderedChildren = isReverseDir ? [...children] : [...children].reverse();
    const parentWraps = frameWillWrap(shape, children, ctx.inferWrapFromPositions);
    inner = orderedChildren
      .map((child) => {
        // Absolute flex items are removed from flex flow; `flex: 1` / `height: 100%`
        // sizing no longer applies, so the child emits its own explicit px dimensions
        // and the sizing style is skipped (the absolute-position style provides placement).
        const isAbsolute = !!(child as unknown as { layoutItemAbsolute?: boolean })
          .layoutItemAbsolute;
        const autoW = isAbsolute || child.layoutItemHSizing === 'auto';
        const autoH = isAbsolute || child.layoutItemVSizing === 'auto';
        // a straight path is drawn in a larger svg box: its margins shrink to match
        const item = layoutItemOfPath(child);
        const sizingStyle = isAbsolute ? '' : layoutItemSizingStyle(item, shape, parentWraps);
        const shift = parentFrameShift(child, { _parentTransform: childTransform });
        const itemStyle = mergeStyles(
          sizingStyle,
          layoutItemMarginStyle(item),
          layoutItemAlignSelfStyle(child),
          layoutItemMinMaxStyle(child),
          layoutItemZIndexStyle(child),
          layoutItemAbsoluteStyle(child, frameOffsetX - shift.dx, frameOffsetY - shift.dy),
        );
        const flexCtx: ConverterContext = {
          ...ctx,
          _parentIsLayout: true,
          _parentIsLayoutAutoW: autoW || undefined,
          _parentIsLayoutAutoH: autoH || undefined,
          _parentLayoutItemStyles: itemStyle || undefined,
          _layoutFlowItem: !isAbsolute || undefined,
          _parentTransform: childTransform,
        };
        return renderShape(child, objects, flexCtx);
      })
      .join('');
  } else if (isGrid) {
    inner = children
      .map((child) => {
        const cell = findCellForShape(shape, child.id);
        const cellStyle = mergeStyles(
          cell ? gridCellStyle(cell) : '',
          layoutItemMarginStyle(layoutItemOfPath(child)),
          // as a flex item: Penpot clamps a fill / auto grid child too
          layoutItemMinMaxStyle(child),
        );
        // Reset the flex-child flags this frame may have inherited as a flex
        // item itself: a grid child is sized by its own box, whatever the
        // grid's parent is (else a read rooted higher up wrote `width:100%`).
        const gridCtx: ConverterContext = {
          ...ctx,
          _forceRelative: true,
          _parentIsLayout: false,
          _parentIsLayoutAutoW: undefined,
          _parentIsLayoutAutoH: undefined,
          _parentLayoutItemStyles: cellStyle || undefined,
          _layoutFlowItem: !child.layoutItemAbsolute || undefined,
          _parentTransform: childTransform,
        };
        return renderShape(child, objects, gridCtx);
      })
      .join('');
  } else {
    const childCtx: ConverterContext = {
      ...ctx,
      _isCanvasTopLevel: false,
      _isChildOfRoot: isRoot,
      _forceRelative: false,
      _parentIsLayout: false,
      _parentIsLayoutAutoW: undefined,
      _parentIsLayoutAutoH: undefined,
      _parentLayoutItemStyles: undefined,
      _layoutFlowItem: undefined,
      _offsetX: shapeBox(shape).x,
      _offsetY: shapeBox(shape).y,
      _parentTransform: childTransform,
    };
    inner = children.map((child) => renderShape(child, objects, childCtx)).join('');
  }

  return tag(
    ctx.tagOverride?.(shape) ?? 'div',
    { 'data-id': shape.id, 'data-type': shape.type, style: style || undefined },
    inner,
  );
}
