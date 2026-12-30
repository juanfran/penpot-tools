import type { Shape, Uuid } from '@penpot-tools/converter/types';
import { hintName, layerName, nodeText, textLayerName } from './names';
import { groupGeometry, type Matrix, type Points } from '@penpot-tools/penpot-geom';
import { didYouMeanNames } from '@penpot-tools/penpot-model';
import type { FontCatalog, GrowType, PenpotTextContent } from '@penpot-tools/penpot-text';
import type { MediaSize, MeasuredNode, MeasuredRect } from '../types';
import { fillsFromComputed } from '../visual/fills';
import { splitBoxShadowList, strokesFromComputed } from '../visual/strokes';
import { shadowsFromBoxShadowList } from '../visual/shadows';
import { radiusFromComputed } from '../visual/radius';
import { effectsFromComputed, textShadows } from '../visual/effects';
import {
  flexOrderedByLines,
  flexLayoutFromComputed,
  isFlex,
  isGrid,
  linesInVisualOrder,
  paddingAsWritten,
} from '../layout/flex';
import { gridLayoutFromComputed } from '../layout/grid';
import {
  cssCanStretch,
  isFixedLength,
  isRow,
  layoutItemFromComputed,
  textGrowForSizing,
  type LayoutItemOptions,
} from '../layout/layout-item';
import { linkTreeTokens } from '../tokens/apply';
import { inactiveSvgPaintNote, TokenLinker, type TokenCatalog } from '../tokens/link';
import type { Typography } from '@penpot-tools/converter/types';
import { applyTypographyToContent, typographyConflicts } from './typography';
import { newShapeId } from './shape-id';
import { allocateIds } from './ids';
import { matrixScale, nodeMatrices, shapeGeometry } from './geometry';
import { buildText } from './text';
import { buildSvgShapes, type SvgTokenRef } from './svg';
import { splitChipPatterns } from './chip-split';
import { hugOutsideLayout, planBoxLayouts, textAlignFactor } from './box-layout';
import { planAutoMargins } from './auto-margin';
import { resolveFillInHug, resolveStretchedHug } from '../layout/fill-in-hug';
import { resolveStretchAlign } from '../layout/stretch-align';
import { resolveFillShares } from '../layout/fill-shares';
import { extractInlinePx, parseNumber, parsePx } from './css';
import { detectOcclusions } from './occlusion';
import { detectTightFlexRows } from './tight-flex';
import { constraintsFromInsets } from './constraints';
import { HUG_ATTR } from '../measure/tops';

export const ROOT_ID = '00000000-0000-0000-0000-000000000000' as Uuid;

export interface BuildTreeInput {
  nodes: MeasuredNode[];
  pageId: Uuid;
  /** Page-absolute origin where the content's top-left should be placed. */
  rootOffset: { x: number; y: number };
  /**
   * Name applied to the root board. When undefined, the builder prefers the
   * top element's `data-name`, falling back to a generic default.
   */
  rootName?: string;
  /** Parent of the new top-level shape(s) (page root by default). */
  parentBoardId?: Uuid;
  /** Frame of the new top-level shape(s). Defaults to `parentBoardId`. */
  frameId?: Uuid;
  /** Use `data-id` as shape ids (see `allocateIds`). */
  preserveIds?: boolean;
  /** `auto`: single top element is the root, else a synthetic board. `never`: no synthetic board. */
  wrap?: 'auto' | 'never';
  /** Font catalog for text content (default Penpot's). */
  fontCatalog?: FontCatalog;
  /** The target file's tokens (`var(--x)` links only to these; see `tokens/link.ts`). */
  tokens?: TokenCatalog;
  /** The file's images (`BuildContext.media`): `url(penpot-media:<id>)` backgrounds. */
  media?: Readonly<Record<string, MediaSize>>;
  /** The renderer gradients are stored for (`BuildContext.renderer`). */
  renderer?: 'wasm' | 'svg';
  /**
   * `data-typography` values that name a library typography of the target
   * file (`build/typography.ts`), and that file's id. Texts at or below such
   * an element are linked to it; other values are reported.
   */
  typographies?: {
    resolved: ReadonlyMap<string, Typography>;
    fileId?: string | undefined;
    /** Every typography of the file (`Path / Name`), for did-you-mean. */
    names?: readonly string[];
  };
  /**
   * The top-level elements are children of a board (markup import into a
   * plain board, `cssParent`): it is the containing block of the positioned
   * ones, so their insets become constraints too.
   */
  rootsInBoard?: boolean;
  /** Node rects are already page coordinates (`topLevel: 'page'`): `rootOffset` is ignored. */
  pageCoordinates?: boolean;
}

/** A text shape whose size/position-data the async pass measures. */
export interface TextJob {
  /** Index in `shapes`. */
  shapeIndex: number;
  growType: GrowType;
  /** Untransformed page box. */
  box: MeasuredRect;
  matrix: Matrix | null;
  content: PenpotTextContent;
  /** Chromium kept every paragraph on one line: keep it so in Penpot too. */
  singleLine: boolean;
  /** Index of the node in `BuildTreeResult.nodes`. */
  nodeIndex: number;
  /**
   * Place the measured text in `box` (page coordinates, untransformed) at
   * these fractions (0 start, 0.5 centre, 1 end), as its flex board would.
   */
  anchor?: { x: number; y: number; box: MeasuredRect };
}

export interface BuildTreeResult {
  shapes: Shape[];
  rootShapeId: Uuid;
  /** Resolved name on the root shape (caller name > data-name > default). */
  rootShapeName: string;
  /** Top-level shapes (children of the parent), in paint order. */
  rootIds: Uuid[];
  nodeToShape: Map<number, Uuid>;
  shapeToNode: Map<Uuid, number>;
  warnings: string[];
  /** Distinct token names referenced via `var(--...)` across the tree. */
  referencedTokens: string[];
  /** Texts to measure (`measureTextJobs`). */
  textJobs: TextJob[];
  /** Groups, for `reg-objects` (the backend recomputes their bounds). */
  groupIds: Uuid[];
  /** The nodes after chip splitting (synthetic text children appended). */
  nodes: MeasuredNode[];
}

type ShapeRecord = Record<string, unknown> & { id: Uuid; type: string; name: string };

/** `appliedTokens` keys a library typography excludes (penpot-edit `TYPOGRAPHY_KEYS`). */
const TYPOGRAPHY_TOKEN_KEYS = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'textCase',
  'textDecoration',
  'typography',
];

/** Name of a root without data-name: text content, id/aria/class, else `New design`. */
function rootFallbackName(node: MeasuredNode, kind: string): string {
  if (kind === 'text') return textLayerName(nodeText(node)) ?? 'New design';
  return hintName(node) ?? 'New design';
}

/** Human label for a node — `data-name` if present, otherwise `<tag>`. */
function nodeLabel(node: MeasuredNode): string {
  const name = node.dataAttrs['data-name'];
  return name ? `"${name}"` : `<${node.semanticTag}>`;
}

const SIZINGS = new Set(['fix', 'fill', 'auto']);
const FORCED_TYPES = new Set([
  'frame',
  'group',
  'rect',
  'circle',
  'text',
  'image',
  'path',
  'bool',
  'svg-raw',
]);

/** Sizing of a flex/grid board outside any layout. */
function ownSizing(hug: { hugH: boolean; hugV: boolean }): Record<string, string> {
  return {
    layoutItemHSizing: hug.hugH ? 'auto' : 'fix',
    layoutItemVSizing: hug.hugV ? 'auto' : 'fix',
  };
}

function truthy(v: string | undefined): boolean {
  return v !== undefined && v !== 'false' && v !== '0';
}

type Kind = 'frame' | 'group' | 'rect' | 'circle' | 'text' | 'image' | 'svg';

function kindOf(node: MeasuredNode, warn: (w: string) => void): Kind {
  const forcedRaw = node.dataAttrs['data-type'];
  const forced = forcedRaw && FORCED_TYPES.has(forcedRaw) ? forcedRaw : undefined;
  if (forcedRaw && !forced)
    warn(`unknown data-type "${forcedRaw}"; inferred the type from the element`);
  if (node.svgOuter) return 'svg';
  if (node.imageMediaId) return 'image';
  const hasChildren = node.childIndices.length > 0;
  const isText = node.textContent !== undefined && !hasChildren;
  if (forced === 'group' || forced === 'bool') {
    if (hasChildren) {
      if (forced === 'bool') warn('data-type="bool" is imported as a group of its operands');
      return 'group';
    }
    warn(`data-type="${forced}" needs child elements; created a ${isText ? 'text' : 'rect'}`);
  }
  if (forced === 'rect' || forced === 'circle') {
    if (hasChildren || isText) {
      warn(
        `data-type="${forced}" cannot hold ${hasChildren ? 'children' : 'text'}; created a ${hasChildren ? 'frame' : 'text'}`,
      );
    } else return forced;
  }
  if (forced === 'frame' && !isText) return 'frame';
  if (forced === 'text' && !isText)
    warn('data-type="text" on an element without text content; created a frame/rect');
  if (forced === 'image')
    warn('data-type="image" needs <img src="penpot-media:<id>">; created a rect');
  if (forced === 'path' || forced === 'svg-raw')
    warn(`data-type="${forced}" needs an <svg> element`);
  if (isText) return 'text';
  if (hasChildren) return 'frame';
  // A flex/grid container is a board even when empty (a slot to fill later).
  if (isFlex(node.computedStyle) || isGrid(node.computedStyle)) return 'frame';
  return 'rect';
}

function lowerColors(shape: Record<string, unknown>): void {
  const fix = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) {
        if (
          (k === 'fillColor' || k === 'strokeColor' || k === 'color') &&
          typeof o[k] === 'string'
        ) {
          o[k] = (o[k] as string).toLowerCase();
        } else if (k !== 'content' && k !== 'positionData') o[k] = fix(o[k]);
      }
    }
    return v;
  };
  for (const k of ['fills', 'strokes', 'shadow']) if (shape[k]) fix(shape[k]);
}

/**
 * Convert a flat `MeasuredNode[]` (preorder) into Penpot shapes, exactly as
 * Penpot stores them: geometry from penpot-geom (`selrect`, `points`,
 * `transform`, `transformInverse`, rotation, flips), text content from
 * penpot-text, inline SVG as real paths, layout attributes with Penpot's
 * names. See the package CLAUDE.md for the mapping table.
 */
export function buildTree(input: BuildTreeInput): BuildTreeResult {
  const warnings: string[] = [];
  // Auto margins → what Penpot can express (an End group, align-self).
  const autoMargins = planAutoMargins(splitChipPatterns(input.nodes));
  const nodes = autoMargins.nodes;
  const measuredCount = input.nodes.length;
  const { rootOffset, rootName } = input;
  const parentBoardId = (input.parentBoardId ?? ROOT_ID) as Uuid;
  const rootFrameId = (input.frameId ?? parentBoardId) as Uuid;

  const { ids, warnings: idWarnings } = allocateIds(nodes, { preserveIds: input.preserveIds });
  warnings.push(...idWarnings);

  const tops = nodes.filter((n) => n.parentIndex === null);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.rect.width === 0 && n.rect.height === 0) continue;
    minX = Math.min(minX, n.rect.x);
    minY = Math.min(minY, n.rect.y);
    maxX = Math.max(maxX, n.rect.x + n.rect.width);
    maxY = Math.max(maxY, n.rect.y + n.rect.height);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 1;
    maxY = 1;
  }
  const offset = input.pageCoordinates
    ? { x: 0, y: 0 }
    : { x: rootOffset.x - minX, y: rootOffset.y - minY };
  const matrices = nodeMatrices(nodes, offset);

  const nodeWarnings = new Map<number, string[]>();
  /** Missing fonts → the texts that use the substitute (one warning each). */
  const fontSubs = new Map<string, { requested: string; used: string; texts: string[] }>();
  /**
   * The element the author wrote a text in: a chip's text is its box's
   * (a \`<button>\`), a list marker / item wrapper is its list item's.
   */
  const textLabel = (node: MeasuredNode): string => {
    let n = node;
    while (
      n.parentIndex !== null &&
      (n.index >= measuredCount || n.semanticTag.startsWith('penpot-'))
    )
      n = nodes[n.parentIndex]!;
    const own = node.index < measuredCount ? node.dataAttrs['data-name'] : undefined;
    const name = own && !node.semanticTag.startsWith('penpot-') ? own : n.dataAttrs['data-name'];
    if (name) return `"${name}"`;
    const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
    return `<${n.semanticTag}> "${text.length > 32 ? `${text.slice(0, 31)}…` : text}"`;
  };
  const warnFor = (n: MeasuredNode) => (w: string) => {
    const list = nodeWarnings.get(n.index) ?? [];
    if (!list.includes(w)) list.push(w);
    nodeWarnings.set(n.index, list);
  };
  for (const [i, w] of autoMargins.notes) warnFor(nodes[i]!)(w);
  // on the page an element is a board even when empty: a screen to fill later
  const isScreen = (n: MeasuredNode) =>
    !!input.pageCoordinates && n.parentIndex === null && !n.dataAttrs['data-type'];
  const kinds = nodes.map((n) => {
    const kind = kindOf(n, warnFor(n));
    return kind === 'rect' && isScreen(n) ? 'frame' : kind;
  });
  // `data-typography`: the nearest element naming a typography of the file.
  const typographyTexts = new Set<Uuid>();
  const typographyOf = (n: MeasuredNode): { ref: string; typography: Typography } | undefined => {
    for (let cur: MeasuredNode | undefined = n; cur; ) {
      const ref = cur.dataAttrs['data-typography'];
      const t = ref !== undefined ? input.typographies?.resolved.get(ref) : undefined;
      if (ref !== undefined && t) return { ref, typography: t };
      cur = cur.parentIndex !== null ? nodes[cur.parentIndex] : undefined;
    }
    return undefined;
  };
  for (const n of nodes) {
    const ref = n.dataAttrs['data-typography'];
    if (ref === undefined || input.typographies?.resolved.has(ref)) continue;
    warnFor(n)(
      input.typographies?.fileId
        ? `data-typography "${ref}" is not a typography of this file${didYouMeanNames(ref, input.typographies.names ?? [])}; the text keeps its own styles`
        : `data-typography="${ref}" is not resolved (no library typographies given); the text keeps its own styles`,
    );
  }
  // Absolute/fixed elements Chromium placed against another box than their
  // parent: Penpot keeps them where they were drawn, but inside the parent
  // (it has no containing blocks), which is rarely what the author meant.
  const quoted = (k: number) => JSON.stringify(layerName(nodes[k]!, kinds[k]!));
  for (let i = 0; i < measuredCount; i++) {
    const n = input.nodes[i]!;
    const p = n.parentIndex;
    if (n.containingIndex === undefined || p === null || n.containingIndex === p) continue;
    const cb =
      n.containingIndex === null
        ? input.rootsInBoard
          ? 'the board it is imported into'
          : "the import's top level (no positioned ancestor)"
        : quoted(n.containingIndex);
    warnFor(nodes[i]!)(
      `${n.computedStyle.position}; its containing block is ${cb}, not its parent ${quoted(p)}: add position:relative to ${quoted(p)} if it should anchor there`,
    );
  }
  /** Insets → constraints, when they anchor the element to its Penpot parent. */
  const insetConstraints = (node: MeasuredNode): Record<string, unknown> => {
    if (node.containingIndex === undefined || node.index >= measuredCount) return {};
    const p = input.nodes[node.index]!.parentIndex;
    const anchored =
      p === null
        ? node.containingIndex === null && input.rootsInBoard === true
        : node.containingIndex === p && kinds[p] === 'frame';
    return anchored ? { ...constraintsFromInsets(node) } : {};
  };

  // Padded single-child boxes become flex boards that follow their content.
  planBoxLayouts(nodes, kinds);

  // Transformed items of flex/grid boards get an unrotated wrapper board
  // (see `visit`): their ids are known up front for grid cells and `shapes`.
  const wrapperIds = new Map<number, Uuid>();
  for (const n of nodes) {
    const p = n.parentIndex !== null ? nodes[n.parentIndex] : undefined;
    if (!p || kinds[p.index] !== 'frame') continue;
    if (!isFlex(p.computedStyle) && !isGrid(p.computedStyle)) continue;
    if (n.computedStyle.position === 'absolute' || n.computedStyle.position === 'fixed') continue;
    const t = n.transform;
    if (!t) continue;
    const identity =
      Math.abs(t.a - 1) < 1e-9 &&
      Math.abs(t.d - 1) < 1e-9 &&
      Math.abs(t.b) < 1e-9 &&
      Math.abs(t.c) < 1e-9 &&
      Math.abs(t.e) < 1e-9 &&
      Math.abs(t.f) < 1e-9;
    if (!identity) wrapperIds.set(n.index, newShapeId());
  }
  /** The shape a node puts in its parent's `shapes`: its wrapper, else itself. */
  const slotOf = (index: number): Uuid | undefined =>
    (byIdHas(wrapperIds.get(index)) ? wrapperIds.get(index) : undefined) ?? nodeToShape.get(index);

  // "Promote top to board": a single top-level container or text IS the root.
  const wrapNever = input.wrap === 'never';
  const onlyTop = tops.length === 1 ? tops[0]! : null;
  const promotedTop =
    !wrapNever &&
    onlyTop &&
    kinds[onlyTop.index] !== 'svg' &&
    kinds[onlyTop.index] !== 'image' &&
    (onlyTop.childIndices.length > 0 || onlyTop.textContent !== undefined)
      ? onlyTop
      : null;
  const synthetic = !wrapNever && !promotedTop;
  const rootShapeId = synthetic ? newShapeId() : ids[(promotedTop ?? tops[0] ?? nodes[0])!.index]!;
  const topDataName =
    promotedTop &&
    (promotedTop.dataAttrs['data-name'] ??
      rootFallbackName(promotedTop, kinds[promotedTop.index] ?? 'frame'));
  const rootShapeName =
    rootName ??
    topDataName ??
    (wrapNever && tops[0]
      ? (tops[0].dataAttrs['data-name'] ??
        rootFallbackName(tops[0], kinds[tops[0].index] ?? 'frame'))
      : 'New design');

  const shapes: ShapeRecord[] = [];
  const nodeToShape = new Map<number, Uuid>();
  const shapeToNode = new Map<Uuid, number>();
  const textJobs: TextJob[] = [];
  const groupIds: Uuid[] = [];
  const byId = new Map<Uuid, ShapeRecord>();
  const byIdHas = (id: Uuid | undefined) => !!id && byId.has(id);
  const push = (s: ShapeRecord) => {
    shapes.push(s);
    byId.set(s.id, s);
  };

  /**
   * `var()` paints of inline SVGs: resolved to the token's value by
   * penpot-geom, linked here (the SVG's shapes are not DOM nodes).
   */
  const svgLinker = new TokenLinker(input.tokens);
  const linkSvgTokens = (
    built: readonly Record<string, unknown>[],
    refs: readonly SvgTokenRef[],
    warn: (w: string) => void,
  ) => {
    for (const r of refs) {
      const shape = built.find((s) => s['id'] === r.shapeId);
      if (!shape) continue;
      const linked = svgLinker.link(
        [{ prop: r.attr === 'fill' ? 'fill' : 'stroke', attrs: [r.attr], ref: { css: r.css } }],
        { type: shape['type'] as string, parentHasLayout: false, hasBorder: false },
        warn,
      );
      const name = linked.get(r.attr);
      if (!name) continue;
      shape['appliedTokens'] = {
        ...(shape['appliedTokens'] as Record<string, string> | undefined),
        [r.attr]: name,
      };
      const t = svgLinker.find(r.css);
      if (t?.inactive && t.value !== undefined && !noted.has(t.name)) {
        noted.add(t.name);
        warn(inactiveSvgPaintNote(t.name, t.value));
      }
    }
  };
  /** Inactive tokens already reported (once per import). */
  const noted = new Set<string>();

  const orderTops = (list: MeasuredNode[]) => stackOrder(list);
  if (synthetic) {
    const board: ShapeRecord = {
      id: rootShapeId,
      name: rootShapeName,
      type: 'frame',
      parentId: parentBoardId,
      frameId: rootFrameId,
      ...shapeGeometry(
        {
          x: rootOffset.x,
          y: rootOffset.y,
          width: Math.max(1, Math.ceil(maxX - minX)),
          height: Math.max(1, Math.ceil(maxY - minY)),
        },
        null,
      ),
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
      strokes: [],
      proportionLock: false,
      showContent: true,
      hideFillOnExport: false,
      shapes: orderTops(tops).map((n) => ids[n.index]!),
    };
    push(board);
  }

  /** Paint order of a container's children: Penpot paints the last of `shapes` on top. */
  function stackOrder(children: MeasuredNode[], parent?: MeasuredNode): MeasuredNode[] {
    if (parent && isFlex(parent.computedStyle) && kinds[parent.index] === 'frame') {
      // Penpot lays out a flex board's `shapes` last first (`layout_data.cljc`:
      // `(cond->> children (not reverse?) reverse)`; a `-reverse` direction
      // keeps them, and the browser draws its DOM order reversed): DOM
      // order reversed either way
      const order = [...children].reverse();
      if (!flexOrderedByLines(parent.computedStyle)) return order;
      // a wrapping reversed flow: the in-flow items as drawn, line by line
      // (Penpot lays out the last of `shapes` first), out-of-flow ones kept in their slots
      const inFlow = (n: MeasuredNode) =>
        n.computedStyle.position !== 'absolute' && n.computedStyle.position !== 'fixed';
      const visual = linesInVisualOrder(parent.computedStyle, children.filter(inFlow)).reverse();
      let k = 0;
      return order.map((n) => (inFlow(n) ? visual[k++]! : n));
    }
    // CSS: positioned children with a z-index paint by z-index, ties in DOM order.
    const z = (n: MeasuredNode) => {
      if (!n.computedStyle.position || n.computedStyle.position === 'static') return 0;
      return parseNumber(n.computedStyle.zIndex ?? '') ?? 0;
    };
    return children
      .map((n, i) => ({ n, i, z: z(n) }))
      .sort((a, b) => a.z - b.z || a.i - b.i)
      .map((e) => e.n);
  }

  const frameOf = (parentId: Uuid): Uuid => {
    if (parentId === parentBoardId) return rootFrameId;
    const p = byId.get(parentId);
    if (!p) return rootFrameId;
    return p.type === 'frame' ? p.id : (p['frameId'] as Uuid);
  };

  const visit = (node: MeasuredNode, parentId: Uuid) => {
    const id = ids[node.index]!;
    const kind = kinds[node.index]!;
    const warn = warnFor(node);
    const cs = node.computedStyle;
    let frameId = frameOf(parentId);
    const matrix = matrices[node.index] ?? null;
    const isRoot = node.parentIndex === null;
    const parentNode = node.parentIndex !== null ? nodes[node.parentIndex] : undefined;
    nodeToShape.set(node.index, id);
    if (node.index < measuredCount) shapeToNode.set(id, node.index);

    if (node.transform3d) warn('3D transform: only its 2D part is kept');
    const { sx, sy } = matrixScale(matrix);
    if (Math.abs(sx - 1) > 1e-3 || Math.abs(sy - 1) > 1e-3) {
      warn('scale() resizes the box but not its fonts, strokes or radii in Penpot');
    }

    // Box (page coordinates, untransformed). Flex shrink can crush a leaf
    // with an explicit `width:Npx` below N on its parent's main axis (a 1px
    // separator in a tight row); the authored size is the intent. Only
    // there: a `max-width` / `max-height` that clamps it (`width:600px;
    // max-width:100%`) is the browser's size, and so is any other box.
    let box = {
      x: node.rect.x + offset.x,
      y: node.rect.y + offset.y,
      width: node.rect.width,
      height: node.rect.height,
    };
    if (
      node.childIndices.length === 0 &&
      kind !== 'svg' &&
      kind !== 'image' &&
      kind !== 'text' &&
      parentNode &&
      isFlex(parentNode.computedStyle) &&
      cs.position !== 'absolute' &&
      cs.position !== 'fixed'
    ) {
      const row = isRow(parentNode.computedStyle);
      const shrunk = (dim: 'width' | 'height'): number | null => {
        if ((dim === 'width') !== row) return null;
        const px = extractInlinePx(node.inlineStyle ?? '', dim);
        if (px === null) return null;
        const max = node.authored?.[`max-${dim}`];
        if (max !== undefined && max !== 'none' && !((parsePx(max) ?? -1) >= px)) return null;
        return px;
      };
      const inlineW = shrunk('width');
      const inlineH = shrunk('height');
      if (inlineW !== null && inlineW > box.width) {
        box.x -= (inlineW - box.width) / 2;
        box.width = inlineW;
      }
      if (inlineH !== null && inlineH > box.height) {
        box.y -= (inlineH - box.height) / 2;
        box.height = inlineH;
      }
    }

    const name =
      isRoot && (promotedTop || (wrapNever && tops.length === 1))
        ? (rootName ?? node.dataAttrs['data-name'] ?? rootFallbackName(node, kind))
        : layerName(node, kind);

    // Shared attributes.
    const effects = effectsFromComputed(cs, nodeWarningsList(node));
    const flags: Record<string, unknown> = {};
    if (effects.opacity !== undefined) flags['opacity'] = effects.opacity;
    if (effects.blendMode) flags['blendMode'] = effects.blendMode;
    if (effects.blur) flags['blur'] = effects.blur;
    if (effects.backgroundBlur) flags['backgroundBlur'] = effects.backgroundBlur;
    if (effects.hidden || truthy(node.dataAttrs['data-hidden'])) flags['hidden'] = true;
    if (truthy(node.dataAttrs['data-locked']) || truthy(node.dataAttrs['data-penpot-blocked']))
      flags['blocked'] = true;
    if (truthy(node.dataAttrs['data-penpot-locked'])) flags['locked'] = true;
    Object.assign(flags, insetConstraints(node));

    // Layout item fields when the parent lays this child out.
    let layoutParent =
      parentNode &&
      kinds[parentNode.index] === 'frame' &&
      (isFlex(parentNode.computedStyle) || isGrid(parentNode.computedStyle))
        ? parentNode
        : undefined;
    const itemFields = (opts: LayoutItemOptions): Record<string, unknown> => {
      if (!layoutParent) return {};
      const ps = layoutParent.computedStyle;
      const px = (v: string | undefined) => parsePx(v ?? '') ?? 0;
      const notes: string[] = [];
      const f: Record<string, unknown> = {
        ...layoutItemFromComputed(ps, cs, node, {
          ...opts,
          grid: isGrid(ps),
          parentContent: {
            width:
              layoutParent.rect.width -
              px(ps.paddingLeft) -
              px(ps.paddingRight) -
              px(ps.borderLeftWidth) -
              px(ps.borderRightWidth),
            height:
              layoutParent.rect.height -
              px(ps.paddingTop) -
              px(ps.paddingBottom) -
              px(ps.borderTopWidth) -
              px(ps.borderBottomWidth),
          },
          box: { width: node.rect.width, height: node.rect.height },
          notes,
        }),
      };
      for (const n of notes) warn(n);
      const sizing = node.dataAttrs['data-sizing'];
      if (sizing) {
        const [h, v] = sizing.trim().split(/\s+/);
        if (h && SIZINGS.has(h)) f['layoutItemHSizing'] = h;
        if (v && SIZINGS.has(v)) f['layoutItemVSizing'] = v;
        if (!h || !SIZINGS.has(h) || (v && !SIZINGS.has(v)))
          warn(`data-sizing="${sizing}" must be "<fix|auto|fill> <fix|auto|fill>"`);
      }
      return f;
    };
    // A transformed item: CSS lays it out by its untransformed box, Penpot's
    // flex/grid by its transformed bounds. An unrotated, fixed, unfilled,
    // unclipped wrapper board with the CSS box takes its place in the layout
    // (and its layout-item fields); the shape sits inside it as in CSS.
    const wrapperId = wrapperIds.get(node.index);
    let wrapper: ShapeRecord | null = null;
    if (wrapperId && layoutParent) {
      const parentMatrix = parentNode ? (matrices[parentNode.index] ?? null) : null;
      wrapper = {
        id: wrapperId,
        name: `${name} (layout box)`,
        type: 'frame',
        parentId,
        frameId,
        ...shapeGeometry(
          {
            x: node.rect.x + offset.x,
            y: node.rect.y + offset.y,
            width: node.rect.width,
            height: node.rect.height,
          },
          parentMatrix,
        ),
        fills: [],
        strokes: [],
        proportionLock: false,
        showContent: true,
        hideFillOnExport: false,
        ...itemFields({ childKind: 'leaf' }),
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        shapes: [id],
      };
      push(wrapper);
      parentId = wrapperId;
      frameId = wrapperId;
      layoutParent = undefined;
    }
    if (!layoutParent && !wrapper && node.dataAttrs['data-sizing']) {
      warn('data-sizing only applies to children of a flex/grid board; ignored');
    }

    if (kind === 'svg') {
      const color = cs.color;
      const res = buildSvgShapes({
        svg: node.svgOuter!,
        box,
        matrix,
        id,
        name: node.dataAttrs['data-name'] ?? hintName(node) ?? 'svg',
        parentId,
        frameId,
        ...(color ? { currentColor: color } : {}),
        ...(node.dataAttrs['data-type'] ? { forcedType: node.dataAttrs['data-type'] } : {}),
        clip: (cs.overflowX ?? 'hidden') !== 'visible' || (cs.overflowY ?? 'hidden') !== 'visible',
        resolveVar: (name) => svgLinker.value(name),
        ...(input.renderer ? { renderer: input.renderer } : {}),
      });
      for (const w of res.warnings) warn(w);
      linkSvgTokens(res.shapes, res.tokenRefs, warn);
      if (res.shapes.length === 0) {
        nodeToShape.delete(node.index);
        shapeToNode.delete(id);
        if (wrapper) {
          shapes.splice(shapes.indexOf(wrapper), 1);
          byId.delete(wrapper.id);
        }
        return false;
      }
      const root = res.shapes[0]! as ShapeRecord;
      const svgItem = itemFields({ childKind: 'leaf' });
      // An SVG is drawn at its own size: never stretch it unless asked.
      if (layoutParent && !node.dataAttrs['data-sizing']) {
        svgItem['layoutItemHSizing'] = 'fix';
        svgItem['layoutItemVSizing'] = 'fix';
      }
      Object.assign(root, flags, svgItem);
      if (layoutParent && root.type !== 'frame') keepSvgBox(root, box, warn);
      if (root.type === 'group') groupIds.push(root.id);
      for (const s of res.shapes) {
        if (s['type'] === 'group' && s !== root) groupIds.push(s['id'] as Uuid);
        push(s as ShapeRecord);
      }
      return true;
    }

    const radiusBase = {
      width: box.width,
      height: box.height,
      ...(input.renderer ? { renderer: input.renderer } : {}),
    };
    if (kind === 'text') {
      const t = buildText(node, {
        ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
        ...(node.textVerticalAlign ? { verticalAlign: node.textVerticalAlign } : {}),
      });
      for (const w of t.warnings) warn(w);
      for (const sub of t.substitutions) {
        const key = `${sub.requested}\u0000${sub.used}`;
        const entry = fontSubs.get(key) ?? { ...sub, texts: [] };
        entry.texts.push(textLabel(node));
        fontSubs.set(key, entry);
      }
      const typo = typographyOf(node);
      if (typo && input.typographies?.fileId) {
        // Laid out with the typography already (forced CSS): store its exact values + ref.
        t.content = applyTypographyToContent(
          t.content as unknown as Record<string, unknown>,
          typo.typography as unknown as Record<string, unknown>,
          input.typographies.fileId,
        ) as unknown as typeof t.content;
        typographyTexts.add(id);
        const conflicts = typographyConflicts(
          [node.inlineStyle, ...(node.textRuns ?? []).flatMap((r) => r.inlineStyles ?? [])],
          typo.typography,
          input.fontCatalog,
        );
        if (conflicts.length)
          warn(`data-typography "${typo.ref}" overrides ${conflicts.join(', ')}`);
      }
      const tBox = {
        x: t.box.x + offset.x,
        y: t.box.y + offset.y,
        width: t.box.width,
        height: t.box.height,
      };
      if (t.growType === 'auto-width') tBox.width = Math.ceil(tBox.width);
      const shadow = [
        ...textShadows(cs.textShadow, nodeWarningsList(node)),
        ...(effects.filterShadows ?? []),
      ];
      let growType = t.growType;
      let stretchedAnchor: TextJob['anchor'];
      const item = itemFields({
        childKind:
          growType === 'auto-width'
            ? 'text-auto-width'
            : growType === 'auto-height'
              ? 'text-auto-height'
              : 'text-fixed',
        extraMargin: t.padding,
      });
      // A text stretched across a board that hugs that axis: Penpot sizes the
      // board without its `fill` children, so one sibling's edit would
      // squeeze (and wrap) it. Its content size, placed where its text-align
      // puts the line, looks the same and behaves like CSS.
      const ps = layoutParent ? byId.get(parentId) : undefined;
      if (
        ps &&
        ps['layout'] === 'flex' &&
        !node.dataAttrs['data-grow-type'] &&
        !node.dataAttrs['data-sizing']
      ) {
        const rowParent = String(ps['layoutFlexDir'] ?? 'row').startsWith('row');
        const crossKey = rowParent ? 'layoutItemVSizing' : 'layoutItemHSizing';
        if (item[crossKey] === 'fill' && ps[crossKey] === 'auto') {
          if (rowParent) item[crossKey] = growType === 'fixed' ? 'fix' : 'auto';
          else if (!t.wrapped && node.textWidth !== undefined) {
            const natural = Math.min(Math.ceil(node.textWidth), Math.ceil(tBox.width));
            const f = textAlignFactor(cs);
            // Re-placed once penpot-text sizes it (`measure-texts.ts`).
            if (f) stretchedAnchor = { x: f, y: 0, box: { ...tBox } };
            tBox.x += (tBox.width - natural) * f;
            tBox.width = natural;
            growType = 'auto-width';
            item['layoutItemHSizing'] = 'auto';
            if (item['layoutItemVSizing'] === 'fix' && t.growType !== 'fixed')
              item['layoutItemVSizing'] = 'auto';
            if (f === 0.5) item['layoutItemAlignSelf'] = 'center';
            else if (f === 1) item['layoutItemAlignSelf'] = 'end';
          } else item[crossKey] = 'fix';
        }
      }
      const fields: ShapeRecord = {
        id,
        name,
        type: 'text',
        parentId,
        frameId,
        ...shapeGeometry(tBox, matrix),
        growType,
        content: t.content,
        proportionLock: false,
        ...(shadow.length ? { shadow } : {}),
        ...flags,
        ...item,
      };
      // Visual box properties a text shape can't carry (they would be split
      // into a frame by chip-split unless the type was forced).
      const fills = fillsFromComputed(cs, radiusBase);
      if (fills.length && cs.backgroundClip !== 'text')
        warn('a forced text cannot carry a background; dropped');
      push(fields);
      textJobs.push({
        shapeIndex: shapes.length - 1,
        nodeIndex: node.index,
        growType,
        box: tBox,
        matrix,
        content: t.content,
        singleLine: !t.wrapped,
        ...(stretchedAnchor ? { anchor: stretchedAnchor } : {}),
        ...(node.textAnchor
          ? {
              anchor: {
                x: node.textAnchor.x,
                y: node.textAnchor.y,
                box: {
                  ...node.textAnchor.box,
                  x: node.textAnchor.box.x + offset.x,
                  y: node.textAnchor.box.y + offset.y,
                },
              },
            }
          : {}),
      });
      return true;
    }

    // Box visuals (frame / rect / circle / image).
    const visualWarnings = nodeWarningsList(node);
    const fills: Record<string, unknown>[] =
      kind === 'group'
        ? []
        : (fillsFromComputed(cs, radiusBase, visualWarnings, input.media) as unknown as Record<
            string,
            unknown
          >[]);
    const strokeResult =
      kind === 'group'
        ? { strokes: [], consumedShadowIndices: new Set<number>() }
        : strokesFromComputed(cs, visualWarnings);
    const shadowEntries = kind === 'group' ? [] : splitBoxShadowList(cs.boxShadow);
    const shadowList = [
      ...shadowsFromBoxShadowList(shadowEntries, strokeResult.consumedShadowIndices),
      ...(effects.filterShadows ?? []),
    ];
    const expectedShadows = shadowEntries.length - strokeResult.consumedShadowIndices.size;
    if (expectedShadows > 0 && shadowList.length < expectedShadows)
      warn('box-shadow (parse failed)');
    const radius =
      kind === 'rect' || kind === 'frame' || kind === 'image'
        ? radiusFromComputed(cs, radiusBase)
        : {};
    if (
      kind === 'group' &&
      (fillsFromComputed(cs).length ||
        strokesFromComputed(cs).strokes.length ||
        cs.boxShadow !== 'none')
    ) {
      warn('a group has no fills, strokes or shadows of its own; its box visuals were dropped');
    }

    const base: ShapeRecord = {
      id,
      name,
      type: kind === 'image' ? 'rect' : kind,
      parentId,
      frameId,
      ...shapeGeometry(box, matrix),
      fills,
      strokes: strokeResult.strokes,
      ...(shadowList.length ? { shadow: shadowList } : {}),
      proportionLock: false,
      ...radius,
      ...flags,
    };

    if (kind === 'image') {
      const fit = cs.objectFit || 'fill';
      const natW = node.imageNaturalWidth ?? Math.round(box.width);
      const natH = node.imageNaturalHeight ?? Math.round(box.height);
      const fillImage: Record<string, unknown> = {
        id: node.imageMediaId,
        width: natW,
        height: natH,
        mtype: node.imageMediaType ?? 'image/png',
        keepAspectRatio: fit === 'cover',
      };
      if (fit === 'contain' || fit === 'scale-down' || fit === 'none') {
        // Penpot fills the box (or covers it); place the image in the box like CSS.
        const scale =
          fit === 'none'
            ? 1
            : fit === 'scale-down'
              ? Math.min(1, box.width / natW, box.height / natH)
              : Math.min(box.width / natW, box.height / natH);
        const w = (natW * scale) / box.width;
        const h = (natH * scale) / box.height;
        if (fit === 'none' && (w > 1 || h > 1))
          warn('object-fit: none with an image larger than its box is approximated');
        fillImage['transform'] = {
          x: (1 - Math.min(1, w)) / 2,
          y: (1 - Math.min(1, h)) / 2,
          width: Math.min(1, w),
          height: Math.min(1, h),
        };
      }
      if (cs.objectPosition && cs.objectPosition !== '50% 50%' && fit !== 'fill') {
        warn(`object-position "${cs.objectPosition}" is not supported; the image is centred`);
      }
      if (node.dataAttrs['data-type'] === 'image') {
        base.type = 'image';
        base['metadata'] = {
          id: node.imageMediaId,
          width: natW,
          height: natH,
          mtype: node.imageMediaType ?? 'image/png',
        };
      } else {
        base['fills'] = [{ fillOpacity: 1, fillImage }, ...fills];
      }
      Object.assign(base, itemFields({ childKind: 'leaf' }));
      push(base);
      return true;
    }

    if (kind === 'rect' || kind === 'circle') {
      if (node.imageSrc && !node.imageMediaId) {
        warn(
          `src "${shortSrc(node.imageSrc)}" is not an image of this file: created an empty rect; use src="penpot-media:<id>" (write_markup uploads data:, file and http(s) images itself; upload_media uploads files)`,
        );
      }
      if (kind === 'circle') {
        delete base['r1'];
        delete base['r2'];
        delete base['r3'];
        delete base['r4'];
      }
      Object.assign(base, itemFields({ childKind: 'leaf' }));
      push(base);
      return true;
    }

    // frame / group with children.
    const children = node.childIndices.map((i) => nodes[i]!);
    if (kind === 'group') {
      for (const k of ['fills', 'strokes', 'shadow', 'r1', 'r2', 'r3', 'r4']) delete base[k];
      base['fills'] = [];
      base['strokes'] = [];
      Object.assign(base, itemFields({ childKind: 'frame' }));
      push(base);
      groupIds.push(id);
    } else {
      const overflow =
        (cs.overflowX && cs.overflowX !== 'visible') ||
        (cs.overflowY && cs.overflowY !== 'visible');
      const layoutWarnings = nodeWarningsList(node);
      const inFlow = children.filter(
        (c) => c.computedStyle.position !== 'absolute' && c.computedStyle.position !== 'fixed',
      );
      const flex = flexLayoutFromComputed(cs, layoutWarnings, inFlow);
      const grid = isGrid(cs)
        ? gridLayoutFromComputed(
            cs,
            inFlow.map((c) => ({ node: c, shapeId: wrapperIds.get(c.index) ?? ids[c.index]! })),
            { ...(node.authored ? { authored: node.authored } : {}), warnings: layoutWarnings },
          )
        : null;
      Object.assign(base, {
        showContent: !overflow,
        hideFillOnExport: false,
        ...flex,
        ...grid,
        // An empty board hugs where CSS sized it from its (empty) content, so
        // children added later make it grow.
        ...itemFields({ childKind: 'frame' }),
        // A box laid out as flex hugs its content where CSS did, also outside layouts.
        // Outside a layout (or out of its flow: absolute) a flex/grid board hugs
        // where CSS sized it from its content, else keeps its size.
        ...((!layoutParent ||
          ((cs.position === 'absolute' || cs.position === 'fixed') &&
            !node.dataAttrs['data-sizing'])) &&
        (flex || grid)
          ? ownSizing(node.boxLayout ?? hugOutsideLayout(node))
          : {}),
        shapes: [] as Uuid[],
      });
      push(base);
    }

    // Shapes come out in DOM order; the parent's `shapes` carries the paint order.
    const built = new Set<number>();
    for (const child of children) if (visit(child, id)) built.add(child.index);
    const placed = stackOrder(children, node)
      .filter((c) => built.has(c.index))
      .map((c) => slotOf(c.index)!);
    base['shapes'] = placed;
    if (grid_cellsDropMissing(base, placed)) {
      /* cells referencing skipped children were cleaned */
    }
    return true;
  };

  function nodeWarningsList(node: MeasuredNode): string[] {
    let list = nodeWarnings.get(node.index);
    if (!list) {
      list = [];
      nodeWarnings.set(node.index, list);
    }
    return list;
  }

  const rootIds: Uuid[] = [];
  const topParent = synthetic ? rootShapeId : parentBoardId;
  const builtTops = new Set<number>();
  for (const top of tops) if (visit(top, topParent)) builtTops.add(top.index);
  if (!synthetic) {
    for (const top of orderTops(tops))
      if (builtTops.has(top.index)) rootIds.push(nodeToShape.get(top.index)!);
  }
  if (synthetic) {
    rootIds.push(rootShapeId);
    const board = byId.get(rootShapeId)!;
    board['shapes'] = (board['shapes'] as Uuid[]).filter((s) => byId.has(s));
  }

  // Groups: bounds are the union of their children (bottom-up).
  for (const gid of [...groupIds].reverse()) {
    const g = byId.get(gid);
    if (!g) continue;
    const kids = ((g['shapes'] as Uuid[]) ?? [])
      .map((k) => byId.get(k))
      .filter((k): k is ShapeRecord => !!k);
    if (kids.length)
      Object.assign(g, groupGeometry(kids.map((k) => ({ points: k['points'] as Points }))));
  }

  for (const s of shapes) lowerColors(s);
  // Padding next to a border: stored as written (Penpot's stroke takes no room).
  let insideBorder = 0;
  let maxBorder = 0;
  for (const [index, id] of nodeToShape) {
    const s = byId.get(id);
    const n = nodes[index];
    if (!s || !n || s['type'] !== 'frame') continue;
    const b = paddingAsWritten(s, n.computedStyle);
    if (b > 0) {
      insideBorder++;
      maxBorder = Math.max(maxBorder, b);
    }
  }
  if (insideBorder)
    warnings.push(
      `padding stored as written on ${insideBorder} board${insideBorder === 1 ? '' : 's'} with a border: Penpot's inner stroke takes no room, so the content sits up to ${maxBorder}px closer to the edge than in the browser (a hugging board is that much smaller per side).`,
    );
  // Penpot sizes a hugging board without its `fill` children (see the module).
  resolveFillInHug(shapes);
  // A board the browser drew larger than its content never hugs.
  // Only where CSS could stretch it: elsewhere a larger box is Chromium
  // measuring differently (texts, copies' stand-ins), and it keeps hugging.
  resolveStretchedHug(shapes, (s, axis) => {
    const index = shapeToNode.get(s['id'] as Uuid);
    const node = index !== undefined ? nodes[index] : undefined;
    if (!node) return true;
    const parent = node.parentIndex !== null ? nodes[node.parentIndex] : undefined;
    return cssCanStretch(node, parent, axis, node.dataAttrs[HUG_ATTR] !== undefined);
  });
  // A negative cross-axis margin widens a stretched item in CSS (a list that
  // bleeds to the card's edges). Penpot sizes a `fill` item to the board's
  // content box at most when the board's size is fixed (WASM flex layout:
  // `min(size, across_space)`), so the margin would only shift it: keep the
  // browser's width as a fixed size.
  for (const s of shapes) {
    const p = byId.get(s['parentId'] as Uuid);
    if (!p || p['layout'] !== 'flex' || s['layoutItemAbsolute']) continue;
    const m = s['layoutItemMargin'] as Record<'m1' | 'm2' | 'm3' | 'm4', number> | undefined;
    if (!m) continue;
    const row = String(p['layoutFlexDir'] ?? 'row').startsWith('row');
    const [key, a, b, dim] = row
      ? (['layoutItemVSizing', m.m1, m.m3, 'height'] as const)
      : (['layoutItemHSizing', m.m4, m.m2, 'width'] as const);
    if (s[key] !== 'fill' || !(a < 0 || b < 0) || p[key] === 'auto') continue;
    s[key] = 'fix';
    const n = shapeToNode.get(s['id'] as Uuid);
    if (n !== undefined)
      warnFor(nodes[n]!)(
        `a negative margin does not widen a stretched layer in Penpot; imported with a fixed ${dim} (${Math.round((s[dim] as number) * 100) / 100}px)`,
      );
  }
  // Penpot grows `fill` items equally from their min size, CSS from their
  // flex-basis: the ones a min / max held are fixed, the rest warned.
  const nodeOf = (s: Record<string, unknown>) => {
    const i = shapeToNode.get(s['id'] as Uuid);
    return i !== undefined ? nodes[i] : undefined;
  };
  resolveFillShares(shapes, {
    contentSize: (board, axis) => {
      const n = nodeOf(board);
      if (!n) return undefined;
      const cs = n.computedStyle;
      const px = (v: string | undefined) => parsePx(v ?? '') ?? 0;
      const size = board[axis === 'h' ? 'width' : 'height'];
      if (typeof size !== 'number') return undefined;
      return axis === 'h'
        ? size -
            px(cs.paddingLeft) -
            px(cs.paddingRight) -
            px(cs.borderLeftWidth) -
            px(cs.borderRightWidth)
        : size -
            px(cs.paddingTop) -
            px(cs.paddingBottom) -
            px(cs.borderTopWidth) -
            px(cs.borderBottomWidth);
    },
    explicit: (s) => !!nodeOf(s)?.dataAttrs['data-sizing'],
    warn: (board, m) => {
      const n = nodeOf(board);
      if (n) warnFor(n)(m);
      else warnings.push(m);
    },
  });
  // Penpot's CLJS layout neither adds a cross-start margin nor hugs a `fill`
  // item's cross size under `align-items: stretch`; `start` lays out the same
  // in both layouts without those quirks (layout/stretch-align.ts).
  resolveStretchAlign(shapes);
  // Now that every sizing is final: a `fill` axis is not content-sized.
  for (const job of textJobs) {
    const s = shapes[job.shapeIndex];
    const n = nodes[job.nodeIndex];
    if (!s || !n) continue;
    const warn = warnFor(n);
    const before = job.growType;
    if (byId.get(s['parentId'] as Uuid)?.['layout']) {
      const after = textGrowForSizing(before, s, {
        overflowsWidth: n.textWidth !== undefined && n.textWidth > job.box.width + 2,
        fixedHeight: isFixedLength(n.authored?.['height']),
        explicitV: !!n.dataAttrs['data-sizing'],
      });
      if (after !== before) {
        job.growType = after;
        s['growType'] = after;
        if (n.dataAttrs['data-grow-type'] && !n._chipSplitChild)
          warn(`data-grow-type="${before}" cannot size a fill axis; imported as ${after}`);
      }
    }
    // Penpot has no nowrap: only an auto-width text keeps its line whole.
    const ws = n.computedStyle.whiteSpace;
    if ((ws !== 'nowrap' && ws !== 'pre') || n.dataAttrs['data-grow-type']) continue;
    const grow = job.growType;
    const fill = s['layoutItemHSizing'] === 'fill';
    if (grow !== 'auto-width')
      warn(
        `white-space:${ws} on a ${fill ? 'fill' : 'fixed'}-width text: imported as ${grow}, so it wraps if its line outgrows the box`,
      );
    else if (
      isFixedLength(n.authored?.['width']) &&
      n.textWidth !== undefined &&
      n.textWidth > job.box.width + 2
    )
      warn(
        `width:${n.authored!['width']} is narrower than its ${ws} line (${Math.ceil(n.textWidth)}px): imported as auto-width, ${Math.ceil(n.textWidth)}px wide`,
      );
  }

  const referencedTokens = [
    ...new Set([
      ...linkTreeTokens({ nodes, nodeToShape, byId, catalog: input.tokens, warnFor }),
      ...svgLinker.referenced,
    ]),
  ];
  // A library typography excludes typography tokens (Penpot unapplies them).
  for (const id of typographyTexts) {
    const s = byId.get(id);
    const applied = s?.['appliedTokens'] as Record<string, string> | undefined;
    if (!s || !applied) continue;
    const dropped = TYPOGRAPHY_TOKEN_KEYS.filter((k) => k in applied);
    if (!dropped.length) continue;
    const names = dropped.map((k) => `${k}=${applied[k]}`).join(', ');
    for (const k of dropped) delete applied[k];
    if (!Object.keys(applied).length) delete s['appliedTokens'];
    const n = shapeToNode.get(id);
    if (n !== undefined)
      warnFor(nodes[n]!)(`the library typography replaces token(s) ${names} (not linked)`);
  }

  for (const { requested, used, texts } of fontSubs.values()) {
    const unique = [...new Set(texts)];
    const shown = unique.slice(0, 5).join(', ');
    const more = unique.length - 5;
    warnings.push(
      `font "${requested}" is not available in Penpot; ${texts.length} text${texts.length === 1 ? ' uses' : 's use'} "${used}": ${shown}${more > 0 ? ` and ${more} more` : ''}`,
    );
  }
  for (const n of nodes) {
    const list = nodeWarnings.get(n.index);
    if (!list || list.length === 0) continue;
    warnings.push(`${nodeLabel(n)}: ${list.join('; ')}.`);
  }

  const overlays = new Set<Uuid>();
  for (const n of nodes) {
    const pos = n.computedStyle.position;
    if (pos !== 'absolute' && pos !== 'fixed') continue;
    const id = nodeToShape.get(n.index);
    if (id) overlays.add(id);
  }
  const occlusionWarnings = detectOcclusions(shapes as unknown as Shape[], rootShapeId, overlays);
  const tightFlexWarnings = detectTightFlexRows(nodes);

  return {
    shapes: shapes as unknown as Shape[],
    rootShapeId: rootIds[0] ?? rootShapeId,
    rootShapeName,
    rootIds,
    nodeToShape,
    shapeToNode,
    warnings: [...warnings, ...tightFlexWarnings, ...occlusionWarnings],
    referencedTokens,
    textJobs,
    groupIds,
    nodes,
  };
}

/** Drop grid cell references to children that produced no shape. */
function grid_cellsDropMissing(frame: Record<string, unknown>, placed: Uuid[]): boolean {
  const cells = frame['layoutGridCells'] as Record<string, { shapes: Uuid[] }> | undefined;
  if (!cells) return false;
  const ok = new Set(placed);
  let changed = false;
  for (const cell of Object.values(cells)) {
    const kept = cell.shapes.filter((s) => ok.has(s));
    if (kept.length !== cell.shapes.length) {
      cell.shapes = kept;
      changed = true;
    }
  }
  return changed;
}

/** A src for a message: data: URLs cut short. */
function shortSrc(src: string): string {
  return src.startsWith('data:')
    ? `${src.slice(0, 30)}…`
    : src.length > 80
      ? `${src.slice(0, 77)}…`
      : src;
}

/**
 * A bare path / group standing for an `<svg>` (`data-type="path"`) in a
 * flex / grid board: Penpot lays it out by its drawing's bounds, the browser
 * by the svg's box (a 20×20 icon whose arrow is 11.67×10 made its button
 * 110×32 instead of 118×36). The space of the viewport around the drawing
 * becomes the layer's margins (added to its own), so the layout takes the
 * svg's box; on an axis that is not fixed (`data-sizing`) the drawing's
 * bounds stay its box, warned.
 */
export function keepSvgBox(
  root: ShapeRecord,
  box: { x: number; y: number; width: number; height: number },
  warn: (m: string) => void,
): void {
  const sel = root['selrect'] as
    | { x: number; y: number; width: number; height: number }
    | undefined;
  if (!sel) return;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const gap = {
    m1: r(sel.y - box.y),
    m2: r(box.x + box.width - (sel.x + sel.width)),
    m3: r(box.y + box.height - (sel.y + sel.height)),
    m4: r(sel.x - box.x),
  };
  const fixH = root['layoutItemHSizing'] === 'fix';
  const fixV = root['layoutItemVSizing'] === 'fix';
  if (!fixH) gap.m2 = gap.m4 = 0;
  if (!fixV) gap.m1 = gap.m3 = 0;
  if ((!fixH && r(box.width - sel.width)) || (!fixV && r(box.height - sel.height)))
    warn(
      `a bare ${String(root.type)} (data-type) is laid out by its drawing's bounds (${r(sel.width)}×${r(sel.height)}), not the svg's box (${r(box.width)}×${r(box.height)}), on an axis that is not fixed; drop data-type to keep the svg's box as a board`,
    );
  if (!gap.m1 && !gap.m2 && !gap.m3 && !gap.m4) return;
  const own = (root['layoutItemMargin'] as typeof gap | undefined) ?? {
    m1: 0,
    m2: 0,
    m3: 0,
    m4: 0,
  };
  const m = {
    m1: r(own.m1 + gap.m1),
    m2: r(own.m2 + gap.m2),
    m3: r(own.m3 + gap.m3),
    m4: r(own.m4 + gap.m4),
  };
  root['layoutItemMargin'] = m;
  root['layoutItemMarginType'] =
    m.m1 === m.m2 && m.m2 === m.m3 && m.m3 === m.m4 ? 'simple' : 'multiple';
}
