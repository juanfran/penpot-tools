import type { GeomMatrix, ShapeCommon } from '../../penpot.types';
import type { ConverterContext, ParentTransform } from '../types';
import {
  applyMatrix,
  IDENTITY_MATRIX,
  invertMatrix,
  isIdentityMatrix,
  matrixToCss,
  multiplyMatrix,
} from '../utils/transform';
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
 *
 * Penpot's `transform` is the WORLD transform: a rotated board's children
 * carry the board's rotation in their own matrix. Inside a container that
 * emits its transform (`ctx._parentTransform`, P) the child emits
 * `P⁻¹ · own` instead, so the CSS chain composes back to its world matrix.
 * `own` is identity for shapes whose content is already in world
 * coordinates (paths, bools, svg-only groups).
 */
export function combinedTransformStyle(
  shape: ShapeCommon,
  ctx: Pick<ConverterContext, '_parentTransform'> = {},
  own: GeomMatrix | undefined = shape.transform,
): string {
  let m = own && !isIdentityMatrix(own) ? own : undefined;
  const p = ctx._parentTransform;
  if (p) m = multiplyMatrix(invertMatrix(p.matrix), m ?? IDENTITY_MATRIX);
  if (!m || isIdentityMatrix(m)) return '';
  return decl.transform(matrixToCss(m));
}

/**
 * The transform a container hands to its children: its world matrix about
 * its selrect centre, or undefined when it draws unrotated.
 */
export function ownParentTransform(shape: ShapeCommon): ParentTransform | undefined {
  const m = shape.transform;
  if (!m || isIdentityMatrix(m)) return undefined;
  const box = shapeBox(shape);
  return { matrix: m, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
}

/**
 * How far a shape's stored (world) box moves once expressed in the
 * unrotated frame of `ctx._parentTransform`: its centre c maps to
 * `Pc + P⁻¹(c − Pc)`. Zero outside a transformed container.
 */
export function parentFrameShift(
  shape: ShapeCommon,
  ctx: Pick<ConverterContext, '_parentTransform'>,
): { dx: number; dy: number } {
  const p = ctx._parentTransform;
  if (!p) return { dx: 0, dy: 0 };
  const box = shapeBox(shape);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const local = applyMatrix(invertMatrix(p.matrix), cx - p.cx, cy - p.cy);
  return { dx: p.cx + local.x - cx, dy: p.cy + local.y - cy };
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
    const { dx, dy } = parentFrameShift(shape, ctx);
    positionStyle = absolutePositionStyle(
      shape,
      ctx._isChildOfRoot,
      (ctx._offsetX ?? 0) - dx,
      (ctx._offsetY ?? 0) - dy,
    );
  }

  if (ctx._parentLayoutItemStyles) {
    return mergeStyles(positionStyle, ctx._parentLayoutItemStyles);
  }
  return positionStyle;
}
