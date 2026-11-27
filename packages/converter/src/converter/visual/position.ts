import type { ShapeCommon } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { isIdentityMatrix, matrixToCss } from '../utils/transform';
import { mergeStyles } from '../utils/style';
import { px } from '../utils/css';
import { decl } from '../decl';
import { shapeBox } from '../utils/geometry';

/**
 * CSS `transform` reproducing a shape's own rotation / flip.
 *
 * Penpot stores the shape's box (`selrect`, x/y/width/height) UNROTATED, with
 * the same centre as the visual shape, and renders it with
 * `translate(center) · transform · translate(-center)`. The box is placed at
 * the selrect and CSS's default `transform-origin: 50% 50%` is that same
 * centre, so `matrix(transform)` alone reproduces Penpot's render — rotation
 * (clockwise on screen, like CSS) and flips (negative scale) included.
 *
 * `rotation` is never used on its own: the matrix already contains it, and
 * Penpot draws a shape with `rotation` but an identity (or missing) matrix
 * unrotated, so no transform is emitted then either.
 */
export function combinedTransformStyle(shape: ShapeCommon): string {
  if (shape.transform === undefined || isIdentityMatrix(shape.transform)) return '';
  return decl.transform(matrixToCss(shape.transform));
}

export function absolutePositionStyle(
  shape: ShapeCommon,
  isChildOfRoot = false,
  offsetX = 0,
  offsetY = 0,
): string {
  const position = isChildOfRoot && shape.fixedScroll ? 'fixed' : 'absolute';
  const box = shapeBox(shape);
  return [
    decl.position(position),
    decl.left(box.x - offsetX),
    decl.top(box.y - offsetY),
    decl.width(box.width),
    decl.height(box.height),
  ].join(' ');
}

function relativePositionStyle(shape: ShapeCommon): string {
  const box = shapeBox(shape);
  return [decl.position('relative'), decl.width(box.width), decl.height(box.height)].join(' ');
}

export function topLevelPositionStyle(shape: ShapeCommon, isChildOfRoot = false): string {
  const position = isChildOfRoot && shape.fixedScroll ? 'fixed' : 'absolute';
  const box = shapeBox(shape);
  return mergeStyles(
    decl.position(position),
    decl.top(0),
    decl.left(0),
    decl.width(box.width),
    decl.height(box.height),
    decl.transform(`translate(${px(box.x)}, ${px(box.y)})`),
  );
}

export function resolvePositionOutput(shape: ShapeCommon, ctx: ConverterContext): string {
  let positionStyle: string;
  if (ctx._parentIsLayout) {
    const itemStyles = ctx._parentLayoutItemStyles ?? '';
    const itemHasWidth = /(^|\s|;)\s*width\s*:/.test(itemStyles);
    const itemHasHeight = /(^|\s|;)\s*height\s*:/.test(itemStyles);

    const parts: string[] = [];
    if (!itemHasWidth) {
      parts.push(ctx._parentIsLayoutAutoW ? decl.width(shapeBox(shape).width) : decl.width('100%'));
    }
    if (!itemHasHeight) {
      parts.push(
        ctx._parentIsLayoutAutoH ? decl.height(shapeBox(shape).height) : decl.height('100%'),
      );
    }
    positionStyle = parts.join(' ');
  } else if (ctx._forceRelative) {
    positionStyle = relativePositionStyle(shape);
  } else if (ctx._isCanvasTopLevel) {
    positionStyle = topLevelPositionStyle(shape, ctx._isChildOfRoot);
  } else {
    positionStyle = absolutePositionStyle(
      shape,
      ctx._isChildOfRoot,
      ctx._offsetX ?? 0,
      ctx._offsetY ?? 0,
    );
  }

  if (ctx._parentLayoutItemStyles) {
    return mergeStyles(positionStyle, ctx._parentLayoutItemStyles);
  }
  return positionStyle;
}
