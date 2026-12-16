import { linearToBoxUnits } from '@penpot-tools/converter';
import type { Gradient, Shape, Uuid } from '@penpot-tools/converter/types';
import {
  applyToPoint,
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
  /**
   * The renderer gradients are stored for (`BuildContext.renderer`): `svg`
   * re-expresses linear ones in the unit box (converter `gradient-space.ts`).
   */
  renderer?: 'wasm' | 'svg';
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
  const {
    root,
    warnings,
    viewBox,
    fit,
    matrix: vbMatrix,
  } = svgToShapeSpecs(input.svg, input.box, {
    ...(input.currentColor ? { currentColor: input.currentColor } : {}),
    name: input.name,
    ...(input.resolveVar ? { resolveVar: input.resolveVar } : {}),
    ...(input.clip ? { clips: true } : {}),
  });
  if (fit) warnings.push(`svg: ${fit}`);
  // `slice` crops what its viewBox maps outside the box: the fit line says
  // so; the crop warning names only layers drawn outside the viewBox too.
  const sliced =
    fit && / slice /.test(fit) && viewBox
      ? boundsOf(
          [
            { x: viewBox.x, y: viewBox.y },
            { x: viewBox.x + viewBox.width, y: viewBox.y + viewBox.height },
          ].map((p) => applyToPoint(vbMatrix, p)),
        )
      : undefined;
  const nameOf = layerNames(root, input.name);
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
  const gradientIn = (g: Gradient, s: ShapeSpec, to: GradientFrame): Gradient => {
    const px = m ? (remapGradient(g, s.geometry, m, to) ?? g) : g;
    return input.renderer === 'svg'
      ? (linearToBoxUnits(px as never, to.selrect.width, to.selrect.height) as Gradient)
      : px;
  };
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
    const kids = spec.children.map((c) => build(c, newShapeId(), nameOf(c), id, frameId));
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
    cropWarning(root.children, input, viewBox, false, warnings, sliced);
    return { shapes, rootId: input.id, warnings, tokenRefs };
  }
  if (input.forcedType === 'group') {
    build(root, input.id, input.name, input.parentId);
    cropWarning(root.children, input, viewBox, false, warnings, sliced);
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
  const kids = root.children.map((c) => build(c, newShapeId(), nameOf(c), input.id, input.id));
  board['shapes'] = kids.map((k) => k['id']);
  cropWarning(root.children, input, viewBox, true, warnings, sliced);
  return { shapes, rootId: input.id, warnings, tokenRefs };
}

/** What penpot-geom names an svg element with no data-name / id / label: its tag. */
const SVG_TAGS: Record<string, string> = {
  path: 'path',
  rect: 'rect',
  circle: 'circle',
  ellipse: 'ellipse',
  line: 'line',
  polyline: 'polyline',
  polygon: 'polygon',
  g: 'group',
  use: 'use',
  svg: 'svg',
  a: 'link',
  switch: 'switch',
};

/**
 * Layer names for the svg's elements: their own (data-name, id, label) when
 * they have one, else the svg's name and their kind (`Star icon path`;
 * `Clock path 2` for the second of a kind), so a layer list and a name
 * selector tell the icon's paths from its clipping board instead of showing
 * a row of `path`s.
 */
function layerNames(root: ShapeSpec, svgName: string): (s: ShapeSpec) => string {
  const names = new Map<ShapeSpec, string>();
  const count = new Map<string, number>();
  const walk = (specs: readonly ShapeSpec[]) => {
    for (const c of specs) {
      const kind = SVG_TAGS[c.name];
      if (kind) {
        const n = (count.get(kind) ?? 0) + 1;
        count.set(kind, n);
        names.set(c, `${svgName} ${kind}${n > 1 ? ` ${n}` : ''}`);
      }
      if (c.kind === 'group') walk(c.children);
    }
  };
  if (root.kind === 'group') walk(root.children);
  return (s) => names.get(s) ?? s.name;
}

function boundsOf(pts: readonly { x: number; y: number }[]) {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function union(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return boundsOf([
    { x: a.x, y: a.y },
    { x: a.x + a.width, y: a.y + a.height },
    { x: b.x, y: b.y },
    { x: b.x + b.width, y: b.y + b.height },
  ]);
}

/** px a drawing may pass the viewport before it counts (anti-aliasing, rounding). */
const CROP_TOL = 0.5;
const px = (n: number) => String(Math.round(n * 10) / 10);

/**
 * Layers drawn outside the svg viewport (its CSS box), in the svg's own
 * (untransformed) space: the browser crops them (`overflow: hidden`, the UA
 * default). On a board that clips, Penpot crops them too: say which svg and
 * viewBox, as lint's layout check only sees a board. As a group / single
 * path nothing clips: they show in Penpot and not in the browser.
 */
function cropWarning(
  specs: readonly ShapeSpec[],
  input: SvgBuildInput,
  viewBox: { x: number; y: number; width: number; height: number } | undefined,
  board: boolean,
  warnings: string[],
  /** Page box of a `slice` viewBox: what it crops is in the fit line already. */
  sliced?: { x: number; y: number; width: number; height: number },
): void {
  if (!input.clip) return;
  const b = input.box;
  const r = sliced ? union(b, sliced) : b;
  const over = { left: 0, right: 0, above: 0, below: 0 };
  let layers = 0;
  const visit = (s: ShapeSpec) => {
    if (s.hidden) return;
    if (s.kind === 'group') {
      for (const c of s.children) visit(c);
      return;
    }
    const pts = s.geometry.points as readonly { x: number; y: number }[];
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const o = {
      left: r.x - Math.min(...xs),
      right: Math.max(...xs) - (r.x + r.width),
      above: r.y - Math.min(...ys),
      below: Math.max(...ys) - (r.y + r.height),
    };
    if (Object.values(o).every((v) => v <= CROP_TOL)) return;
    layers++;
    for (const k of Object.keys(o) as (keyof typeof o)[]) over[k] = Math.max(over[k], o[k]);
  };
  for (const s of specs) visit(s);
  if (!layers) return;
  const amounts = (Object.keys(over) as (keyof typeof over)[])
    .filter((k) => over[k] > CROP_TOL)
    .map((k) => `${px(over[k])}px ${k}`)
    .join(', ');
  const vb = viewBox
    ? ` (viewBox "${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}")`
    : '';
  const n = `${layers} layer${layers === 1 ? '' : 's'}`;
  warnings.push(
    board
      ? `svg: its ${px(b.width)}×${px(b.height)} viewport${vb} crops ${n} drawn outside it (up to ${amounts}), as the browser does`
      : `svg: ${n} drawn outside its ${px(b.width)}×${px(b.height)} viewport${vb} (up to ${amounts}) ${layers === 1 ? 'shows' : 'show'} in Penpot: the browser crops ${layers === 1 ? 'it' : 'them'}, a ${input.forcedType === 'group' ? 'group' : 'path'} does not clip`,
  );
}

export type { Shape };
