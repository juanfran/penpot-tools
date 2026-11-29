/**
 * New layers in patch mode: an element without `data-id` becomes a shape
 * built from the same CSS → attribute mapping the planner uses for edits,
 * so a shape created from markup X serializes back to X.
 */
import { randomUUID } from 'node:crypto';
import { svgToShapeSpecs, type ShapeSpec } from '@penpot-tools/penpot-geom';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { serializeNode, type MElement } from './html.ts';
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
 * Shapes for a new inline `<svg>` placed in `box`: a group named after the
 * element holding paths / rects / ellipses (penpot-geom's own SVG reader).
 */
export function svgShapes(
  el: MElement,
  box: Box,
  name: string | undefined,
  parentId: Uuid,
  frameId: Uuid,
  warnings: string[],
  /** The file's tokens by CSS name: `var()` paints take the value and link the token. */
  tokens?: { value(css: string): string | undefined; known(css: string): string | undefined },
): Rec[] {
  const svg = serializeNode(el);
  const res = svgToShapeSpecs(svg, box, {
    ...(name ? { name } : {}),
    ...(tokens
      ? { resolveVar: (n: string) => (tokens.known(n) ? tokens.value(n) : undefined) }
      : {}),
  });
  /** `appliedTokens` of a spec's `var()` paints. */
  const applied = (spec: ShapeSpec): Rec => {
    const out: Record<string, string> = {};
    const fill = spec.tokens?.fill && tokens?.known(spec.tokens.fill);
    const stroke = spec.tokens?.stroke && tokens?.known(spec.tokens.stroke);
    if (fill) out['fill'] = fill;
    if (stroke) out['strokeColor'] = stroke;
    return Object.keys(out).length ? { appliedTokens: out } : {};
  };
  for (const w of res.warnings) warnings.push(`svg "${name ?? 'svg'}": ${w}`);
  const out: Rec[] = [];
  const emit = (spec: ShapeSpec, pid: Uuid, isRoot: boolean): Uuid => {
    const id = newId();
    const common: Rec = {
      id,
      name: isRoot && name ? name : spec.name,
      parentId: pid,
      frameId,
      proportionLock: false,
      ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
      ...(spec.hidden ? { hidden: true } : {}),
      ...(spec.blendMode ? { blendMode: spec.blendMode } : {}),
    };
    if (spec.kind === 'group') {
      const g: Rec = {
        ...common,
        type: 'group',
        ...spec.geometry,
        shapes: [],
        fills: [],
        strokes: [],
      };
      out.push(g);
      g['shapes'] = spec.children.map((c) => emit(c, id, false));
      return id;
    }
    if (spec.kind === 'path') {
      out.push({
        ...common,
        type: 'path',
        ...spec.geometry,
        x: null,
        y: null,
        width: null,
        height: null,
        content: spec.content,
        fills: spec.fills,
        strokes: spec.strokes,
        ...applied(spec),
        ...(spec.svgAttrs ? { svgAttrs: spec.svgAttrs } : {}),
      });
      return id;
    }
    if (spec.kind === 'rect') {
      const r = spec.radius ?? 0;
      out.push({
        ...common,
        type: 'rect',
        ...spec.geometry,
        r1: r,
        r2: r,
        r3: r,
        r4: r,
        fills: spec.fills,
        strokes: spec.strokes,
        ...applied(spec),
      });
      return id;
    }
    out.push({
      ...common,
      type: 'circle',
      ...spec.geometry,
      fills: spec.fills,
      strokes: spec.strokes,
      ...applied(spec),
    });
    return id;
  };
  emit(res.root, parentId, true);
  return out;
}
