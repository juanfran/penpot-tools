/**
 * New layers in patch mode: an element without `data-id` becomes a shape
 * built from the same CSS → attribute mapping the planner uses for edits,
 * so a shape created from markup X serializes back to X.
 */
import { randomUUID } from 'node:crypto';
import type { Matrix } from '@penpot-tools/penpot-geom';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { buildSvgShapes, inactiveSvgPaintNote } from '@penpot-tools/html-to-penpot';
import { serializeNode, type MElement } from './html.ts';
import type { PatchTokens } from './patch.ts';
import type { Box } from './measure.ts';
import { newGeometry } from './geometry.ts';
import type { Rec } from './shapes.ts';

export function newId(): Uuid {
  return randomUUID() as Uuid;
}

const DEFAULT_NAMES: Record<string, string> = {
  frame: 'Board',
  rect: 'Rectangle',
  circle: 'Ellipse',
  group: 'Group',
  image: 'Image',
  path: 'Path',
  text: 'Text',
};

export function baseShape(
  type: string,
  id: Uuid,
  name: string | undefined,
  box: Box,
  rotation: number,
): Rec {
  const shape: Rec = {
    id,
    type,
    name: name ?? DEFAULT_NAMES[type] ?? type,
    ...newGeometry(box, rotation),
    flipX: false,
    flipY: false,
    proportionLock: false,
  };
  switch (type) {
    case 'frame':
      Object.assign(shape, {
        shapes: [],
        fills: [],
        strokes: [],
        r1: 0,
        r2: 0,
        r3: 0,
        r4: 0,
        showContent: true,
        hideFillOnExport: false,
        proportion: 1,
      });
      break;
    case 'rect':
      Object.assign(shape, { fills: [], strokes: [], r1: 0, r2: 0, r3: 0, r4: 0, proportion: 1 });
      break;
    case 'circle':
      Object.assign(shape, { fills: [], strokes: [], proportion: 1 });
      break;
    case 'image':
      Object.assign(shape, { fills: [], strokes: [], r1: 0, r2: 0, r3: 0, r4: 0, proportion: 1 });
      break;
    case 'group':
      Object.assign(shape, { shapes: [], fills: [], strokes: [], proportion: 1 });
      break;
    case 'text':
      Object.assign(shape, { fills: [], strokes: [] });
      break;
  }
  return shape;
}

/**
 * Shapes for a new inline `<svg>` placed in `box`, built exactly as import
 * builds it (html-to-penpot `buildSvgShapes`): a board with the svg's box
 * (clipping like the svg unless its `overflow` is visible) holding paths /
 * rects / ellipses placed by the viewBox, with the same fit and crop
 * warnings. `var()` paints draw the token's value and link it (a token only
 * inactive sets hold: that set's value, warned once).
 */
export function svgShapes(args: {
  el: MElement;
  /** Untransformed page box of the element. */
  box: Box;
  /** Page transform of the element (rotation / flip), or null. */
  matrix: Matrix | null;
  id: Uuid;
  name: string | undefined;
  parentId: Uuid;
  frameId: Uuid;
  /** The svg's own CSS (`overflow`, `color`). */
  style: ReadonlyMap<string, string>;
  warnings: string[];
  tokens?: Pick<PatchTokens, 'paint' | 'known' | 'inactiveValue'>;
  /** Inactive tokens already reported in this patch. */
  noted?: Set<string>;
  /** The renderer gradients are stored for (html-to-penpot `BuildContext.renderer`). */
  renderer?: 'wasm' | 'svg';
}): Rec[] {
  const { tokens, warnings } = args;
  const name = args.name ?? 'svg';
  const overflow = args.style.get('overflow') ?? 'hidden';
  const color = args.style.get('color');
  // `data-type="path"` / `bool` / `group`: the bare drawing, as import builds it
  const forcedType = args.el.attrs.get('data-type');
  const res = buildSvgShapes({
    svg: serializeNode(args.el),
    ...(forcedType ? { forcedType } : {}),
    box: args.box,
    matrix: args.matrix,
    id: args.id,
    name,
    parentId: args.parentId,
    frameId: args.frameId,
    ...(color && !/var\(/i.test(color) ? { currentColor: color } : {}),
    clip: overflow !== 'visible',
    ...(tokens ? { resolveVar: (n: string) => tokens.paint(n) } : {}),
    ...(args.renderer ? { renderer: args.renderer } : {}),
  });
  for (const w of res.warnings) warnings.push(`svg "${name}": ${w}`);
  const noted = args.noted ?? new Set<string>();
  for (const r of res.tokenRefs) {
    const tokenName = tokens?.known(r.css);
    const shape = res.shapes.find((s) => s['id'] === r.shapeId);
    if (!tokenName || !shape) continue;
    shape['appliedTokens'] = {
      ...(shape['appliedTokens'] as Record<string, string> | undefined),
      [r.attr]: tokenName,
    };
    const inactive = tokens?.inactiveValue(r.css);
    if (inactive !== undefined && !noted.has(tokenName)) {
      noted.add(tokenName);
      warnings.push(`svg "${name}": ${inactiveSvgPaintNote(tokenName, inactive)}`);
    }
  }
  return res.shapes as Rec[];
}
