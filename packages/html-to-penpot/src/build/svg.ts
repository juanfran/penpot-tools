import type { Gradient, Shape, Uuid } from '@penpot-tools/converter/types';
import {
  applyToPoints,
  geometryFromPoints,
  groupGeometry,
  pathGeometry,
  remapGradient,
  svgToShapeSpecs,
  type GradientFrame,
  transformPathContent,
  type Matrix,
  type Points,
  type ShapeSpec,
} from '@penpot-tools/penpot-geom';
import { newShapeId } from './shape-id';
import { shapeGeometry } from './geometry';

export interface SvgBuildInput {
  svg: string;
  /** Untransformed page box of the `<svg>` element. */
  box: { x: number; y: number; width: number; height: number };
  /** Page transform of the element (rotation/flip), or null. */
  matrix: Matrix | null;
  /** Id and name for the root shape (the element's own). */
  id: Uuid;
  name: string;
  parentId: Uuid;
  frameId: Uuid;
  /** CSS `color` of the element (`currentColor`). */
  currentColor?: string;
  /**
   * `data-type` of the element: `path`/`bool` collapse a single-path SVG into
   * that path, `group` keeps the legacy group sized to its paths.
   */
  forcedType?: string;
  /** The `<svg>` clips its content (CSS `overflow` not visible; the UA default). */
  clip?: boolean;
  /** Value of a custom property (a token) for `var()` paints (penpot-geom `resolveVar`). */
  resolveVar?: (name: string) => string | undefined;
}

/** A solid fill / stroke an SVG `var()` painted: the token to link on that shape. */
export interface SvgTokenRef {
  shapeId: Uuid;
  attr: 'fill' | 'strokeColor';
  /** Custom property name, no `--`. */
  css: string;
}

export interface SvgBuildResult {
  /** Root first, then descendants (parents before children). */
  shapes: Record<string, unknown>[];
  rootId: Uuid;
  warnings: string[];
  tokenRefs: SvgTokenRef[];
}

function lower(c: string): string {
  return c.toLowerCase();
}

/**
 * Inline `<svg>` → real Penpot shapes (group + path / rect / circle) through
 * penpot-geom's `svgToShapeSpecs`: paths get `content` + the selrect/points
 * Penpot doesn't compute itself (`pathGeometry`), and unsupported SVG features
 * come back as warnings. A transformed `<svg>` (CSS rotate/flip) has the
 * matrix baked into every child: path content is transformed, rects and
 * circles get rotated geometry, groups are the union of their children.
 */
export function buildSvgShapes(input: SvgBuildInput): SvgBuildResult {
  const { root, warnings } = svgToShapeSpecs(input.svg, input.box, {
    ...(input.currentColor ? { currentColor: input.currentColor } : {}),
    name: input.name,
    ...(input.resolveVar ? { resolveVar: input.resolveVar } : {}),
  });
  const shapes: Record<string, unknown>[] = [];
  const tokenRefs: SvgTokenRef[] = [];
  const refsOf = (s: ShapeSpec, id: Uuid) => {
    if (s.tokens?.fill) tokenRefs.push({ shapeId: id, attr: 'fill', css: s.tokens.fill });
    if (s.tokens?.stroke)
      tokenRefs.push({ shapeId: id, attr: 'strokeColor', css: s.tokens.stroke });
  };
  const m = input.matrix;

  /**
   * Gradients are relative to the spec's own box: when the element's matrix
   * is baked in (`to` = the transformed geometry), they follow it.
   */
  const gradientIn = (g: Gradient, s: ShapeSpec, to: GradientFrame): Gradient =>
    m ? (remapGradient(g, s.geometry, m, to) ?? g) : g;
  const fillsOf = (s: ShapeSpec, to: GradientFrame) =>
    s.fills.map((f) =>
      f.fillColorGradient
        ? { ...f, fillColorGradient: gradientIn(f.fillColorGradient, s, to) }
        : { ...f, fillColor: lower(f.fillColor) },
    );
  const strokesOf = (s: ShapeSpec, to: GradientFrame) =>
    s.strokes.map((st) =>
      st.strokeColorGradient
        ? { ...st, strokeColorGradient: gradientIn(st.strokeColorGradient, s, to) }
        : { ...st, strokeColor: lower(st.strokeColor) },
    );
  const common = (s: ShapeSpec) => ({
    ...(s.opacity !== undefined && s.opacity < 1 ? { opacity: s.opacity } : {}),
    ...(s.hidden ? { hidden: true } : {}),
    ...(s.blendMode && s.blendMode !== 'normal' ? { blendMode: s.blendMode } : {}),
    ...(s.svgAttrs && Object.keys(s.svgAttrs).length ? { svgAttrs: s.svgAttrs } : {}),
  });

  /** Returns the built shape (already pushed, children after it). */
  const build = (
    spec: ShapeSpec,
    id: Uuid,
    name: string,
    parentId: Uuid,
    frameId: Uuid = input.frameId,
  ): Record<string, unknown> => {
    if (spec.kind === 'path') {
      const content = m ? transformPathContent(spec.content, m) : spec.content;
      const geometry = pathGeometry(content);
      const shape = {
        id,
        name,
        type: 'path',
        parentId,
        frameId,
        // Penpot keeps x/y/width/height null on paths; the box is the selrect.
        x: null,
        y: null,
        width: null,
        height: null,
        ...geometry,
        content,
        fills: fillsOf(spec, geometry),
        strokes: strokesOf(spec, geometry),
        proportionLock: false,
        ...common(spec),
      };
      shapes.push(shape);
      refsOf(spec, id);
      return shape;
    }
    if (spec.kind === 'rect' || spec.kind === 'circle') {
      const g = m
        ? geometryFromPoints(applyToPoints(m, [...spec.geometry.points] as Points))
        : spec.geometry;
      const shape = {
        id,
        name,
        type: spec.kind,
        parentId,
        frameId,
        ...g,
        fills: fillsOf(spec, g),
        strokes: strokesOf(spec, g),
        proportionLock: false,
        ...(spec.kind === 'rect' && spec.radius
          ? { r1: spec.radius, r2: spec.radius, r3: spec.radius, r4: spec.radius }
          : {}),
        ...common(spec),
      };
      shapes.push(shape);
      refsOf(spec, id);
      return shape;
    }
    // group
    const shape: Record<string, unknown> = {
      id,
      name,
      type: 'group',
      parentId,
      frameId: input.frameId,
      fills: [],
      strokes: [],
      proportionLock: false,
      shapes: [] as Uuid[],
      ...common(spec),
    };
    shapes.push(shape);
    const kids = spec.children.map((c) => build(c, newShapeId(), c.name, id, frameId));
    // SVG paints later children on top; Penpot paints the last of `shapes` on top.
    shape['shapes'] = kids.map((k) => k['id']);
    Object.assign(shape, groupGeometry(kids.map((k) => ({ points: k['points'] as Points }))));
    return shape;
  };

  if (root.children.length === 0) {
    warnings.push(`<svg> "${input.name}" has no drawable content; skipped`);
    return { shapes: [], rootId: input.id, warnings, tokenRefs };
  }
  const single =
    root.children.length === 1 && root.children[0]!.kind !== 'group' ? root.children[0]! : null;
  if (input.forcedType === 'bool') {
    warnings.push(
      `"${input.name}": boolean shapes are imported as their resulting path/group, not as a live boolean`,
    );
  }
  if (
    single &&
    (input.forcedType === 'path' || input.forcedType === 'bool' || input.forcedType === single.kind)
  ) {
    build(
      { ...single, opacity: root.opacity ?? single.opacity },
      input.id,
      input.name,
      input.parentId,
    );
    return { shapes, rootId: input.id, warnings, tokenRefs };
  }
  if (input.forcedType === 'group') {
    build(root, input.id, input.name, input.parentId);
    return { shapes, rootId: input.id, warnings, tokenRefs };
  }
  // The <svg> keeps its CSS box: a board with no fill (clipping like the
  // svg), the drawing inside placed by the viewBox, so the empty space of the
  // icon still takes room in its row.
  const board: Record<string, unknown> = {
    id: input.id,
    name: input.name,
    type: 'frame',
    parentId: input.parentId,
    frameId: input.frameId,
    ...shapeGeometry(input.box, m),
    fills: [],
    strokes: [],
    proportionLock: false,
    showContent: !input.clip,
    hideFillOnExport: false,
    shapes: [] as Uuid[],
    ...common(root),
  };
  shapes.push(board);
  const kids = root.children.map((c) => build(c, newShapeId(), c.name, input.id, input.id));
  board['shapes'] = kids.map((k) => k['id']);
  return { shapes, rootId: input.id, warnings, tokenRefs };
}

export type { Shape };
