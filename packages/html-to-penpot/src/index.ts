import type { Uuid } from '@penpot-tools/converter/types';
import { penpotFontCatalog } from '@penpot-tools/penpot-text';
import { familyHint, measureHtml, viewportWidth, type MeasureInput } from './measure/headless';
import {
  ANCHORED_ATTR,
  bodyAttrs,
  bodyViewport,
  DEFAULT_PAGE_WIDTH,
  DOC_ATTR,
  FIXED_ATTR,
  PAGE_ATTR,
  screenHeight,
  screenHeightIn,
  ROW_ATTR,
  slotWidth,
  viewportsIn,
} from './measure/tops';
import { moveShape } from '@penpot-tools/penpot-geom';
import { prevalidateHtml } from './measure/prevalidate';
import { buildTree, ROOT_ID } from './build/tree';
import { measureTextJobs } from './build/measure-texts';
import { mergeFittedNodes, textFitOverrides } from './build/text-fit';
import { penpotFontsCss } from './build/fonts';
import { overlapping, PLACEMENT_GAP, placeFreeSpot } from './build/placement';
import { isFixedLength } from './layout/layout-item';
import { parsePx } from './build/css';
import { laidOutSize } from './layout/fill-in-hug';
import { regObjectsChange, shapesToAddChanges } from './changes/builder';
import { resolveTypographies, typographyFamily } from './build/typography';
import { dataTokensCss } from './tokens/data-tokens';
import type { BuildContext, BuiltShapes, ChangeBundle, MeasuredNode } from './types';

export type {
  BuildContext,
  BuiltShapes,
  ChangeBundle,
  ExistingObject,
  MeasuredNode,
  TextRun,
  TextRunStyle,
  CatalogToken,
  TokenCatalog,
} from './types';
export {
  DEFAULT_VIEWPORT_WIDTH,
  measureHtml,
  PREFLIGHT_CSS,
  type SizeOverride,
} from './measure/headless';
export { prevalidateHtml } from './measure/prevalidate';
export { DEFAULTS_ATTR } from './measure/walk';
export {
  buildTree,
  keepSvgBox,
  ROOT_ID,
  type BuildTreeInput,
  type BuildTreeResult,
  type TextJob,
} from './build/tree';
export { measureTextJobs } from './build/measure-texts';
export { placeFreeSpot, PLACEMENT_GAP } from './build/placement';
export { penpotFontsCss, familiesInHtml } from './build/fonts';
export { inferGrowType, buildText } from './build/text';
export { lengthSizing, textGrowForSizing, type TextSizingFacts } from './layout/layout-item';
export { stretchAlignQuirk } from './layout/stretch-align';
export {
  placeGridItems,
  type AxisTemplate,
  type PlacementItemInput,
} from './layout/grid-placement';
export {
  resolveBoardFillShares,
  penpotFillShares,
  type FillSharesHooks,
} from './layout/fill-shares';
export { buildSvgShapes, type SvgBuildInput, type SvgBuildResult } from './build/svg';
export { inactiveSvgPaintNote } from './tokens/link';
export {
  applyTypographyToContent,
  findTypography,
  resolveTypographies,
  TYPOGRAPHY_FIELDS,
  type TypographyCatalog,
} from './build/typography';
export { gradientFillFromBackgroundImage, type GradientBox } from './visual/gradients';
export { quoteLayer } from './visual/fills';
export { shapesToAddChanges, regObjectsChange } from './changes/builder';

type ShapeRecord = ReturnType<typeof buildTree>['shapes'][number];

/** Top-left of the nodes' boxes (what `buildTree` places at `rootOffset`). */
function contentOrigin(nodes: readonly MeasuredNode[]): { x: number; y: number } {
  let x = Infinity;
  let y = Infinity;
  for (const n of nodes) {
    if (n.rect.width === 0 && n.rect.height === 0) continue;
    x = Math.min(x, n.rect.x);
    y = Math.min(y, n.rect.y);
  }
  return Number.isFinite(x) ? { x, y } : { x: 0, y: 0 };
}

function contentSize(nodes: MeasuredNode[]): { width: number; height: number } {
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
  return Number.isFinite(minX)
    ? { width: maxX - minX, height: maxY - minY }
    : { width: 1, height: 1 };
}

/**
 * Render `html` in the sandboxed Chromium and build the Penpot shapes it
 * describes, without emitting changes (what the markup `patch` engine diffs).
 *
 * - With `ctx.penpotBaseUrl`, layout is measured with the instance's fonts and
 *   every text gets Penpot's own size and `positionData`.
 * - Without `ctx.rootPosition`, the content goes to a free spot right of
 *   `ctx.existingObjects` (page root only), else to (0, 0).
 */
/**
 * `var(--color.accent)`: a dot is not valid in a CSS custom property name, so
 * Chromium drops the whole declaration (not even the fallback is used). Token
 * names are written with dots, so references are rewritten to the CSS name
 * the converter and `tokensCss` use (`tokenToCssVarName`: dots as dashes);
 * the token linker maps both spellings to the same token.
 */
export function normalizeVarNames(html: string): string {
  return html.replace(/var\(\s*--([A-Za-z0-9_\-.]+)/g, (m, name: string) =>
    name.includes('.') ? m.replace(name, name.replace(/\./g, '-')) : m,
  );
}

/**
 * A top-level block without a width of its own is as wide as the measuring
 * viewport (CSS: `width:auto` fills the containing block). Kept, as CSS
 * says, but a 2400px board is rarely what the author meant.
 */
function viewportWidthWarnings(
  nodes: readonly MeasuredNode[],
  tree: ReturnType<typeof buildTree>,
  viewport: number | null,
): string[] {
  if (viewport === null) return [];
  const out: string[] = [];
  for (const n of nodes) {
    if (n.parentIndex !== null || isFixedLength(n.authored?.['width'])) continue;
    if (Math.abs(n.rect.width - viewport) > 0.5) continue;
    const shape = shapeOfNode(tree, n);
    // An auto-width text sizes itself from its content in Penpot.
    if (!shape || (shape as { growType?: string }).growType === 'auto-width') continue;
    out.push(
      `${JSON.stringify(shape.name)}: no width set: it took the ${viewport}px import viewport; set a width (or width:fit-content)`,
    );
  }
  return out;
}

/**
 * One line per import when `content-box` sizing makes elements wider than
 * the width they declare (`width:1440px; padding:0 80px` → 1600): as a
 * browser draws it, but rarely what a designer means by a 1440 screen.
 */
function contentBoxWarnings(
  nodes: readonly MeasuredNode[],
  tree: ReturnType<typeof buildTree>,
): string[] {
  const hits: string[] = [];
  let count = 0;
  for (const n of nodes) {
    const cs = n.computedStyle;
    // a form control's stand-in: its px width is Chromium's box, not the author's
    if (cs.boxSizing !== 'content-box' || 'data-penpot-control' in n.dataAttrs) continue;
    const authored = n.authored?.['width'];
    if (!isFixedLength(authored)) continue;
    const declared = parsePx(authored ?? '');
    if (declared === null || n.rect.width <= declared + 0.5) continue;
    // widened by its padding and border, not grown or shrunk by a flex line
    const edges = [cs.paddingLeft, cs.paddingRight, cs.borderLeftWidth, cs.borderRightWidth]
      .map((v) => parsePx(v ?? '') ?? 0)
      .reduce((a, b) => a + b, 0);
    if (Math.abs(n.rect.width - (declared + edges)) > 1) continue;
    count++;
    if (hits.length < 3)
      hits.push(`${nodeLabel(tree, n)} is ${Math.round(n.rect.width)} wide for width:${authored}`);
  }
  if (!count) return [];
  return [
    `content-box sizing: ${hits.join(', ')}${count > hits.length ? ` (+${count - hits.length} more)` : ''}: padding and border add to the declared width, as in a browser. Add box-sizing:border-box (or *{box-sizing:border-box}) to keep the widths you wrote`,
  ];
}

function shapeOfNode(tree: ReturnType<typeof buildTree>, n: MeasuredNode) {
  const id = tree.nodeToShape.get(n.index);
  return id ? tree.shapes.find((s) => s.id === id) : undefined;
}

/** A layer's name for a message: its `data-name`, else its tag. */
function nodeLabel(tree: ReturnType<typeof buildTree>, n: MeasuredNode): string {
  return JSON.stringify(shapeOfNode(tree, n)?.name ?? n.dataAttrs['data-name'] ?? n.semanticTag);
}

/**
 * What `topLevel: 'page'` decided, for the author: the flowing document
 * imported as one page board (and how to get separate boards), the page
 * width taken without a `data-viewport`, the boards fixed instead of
 * hugging, and positioned boards drawn over existing content.
 */
function pageWarnings(
  nodes: readonly MeasuredNode[],
  tree: ReturnType<typeof buildTree>,
  pageWidth: { width: number; chosen: boolean },
  existing: BuildContext['existingObjects'],
  parentId: Uuid,
): string[] {
  const out: string[] = [];
  const width = pageWidth.chosen
    ? `the ${pageWidth.width}px page width`
    : `the default ${pageWidth.width}px page width (<body data-viewport="<px>"> sets another)`;
  for (const n of nodes) {
    if (n.parentIndex !== null) continue;
    const name = nodeLabel(tree, n);
    if (n.dataAttrs[DOC_ATTR] !== undefined) {
      const kids = n.childIndices.map((i) => nodeLabel(tree, nodes[i]!));
      const list =
        kids.slice(0, 6).join(', ') + (kids.length > 6 ? `, +${kids.length - 6} more` : '');
      // the body's own width / max-width wins over the page width
      const own = Math.round(n.rect.width);
      const at = Math.abs(own - pageWidth.width) > 1 ? `${own}px (its own width)` : width;
      out.push(
        `${list}: top-level elements without a width of their own flow as one document: its <body> is imported as one page board ${name} at ${at}; give each a width (or data-viewport, data-main) to import them as separate boards`,
      );
    } else if (n.dataAttrs[PAGE_ATTR] !== undefined && !pageWidth.chosen) {
      out.push(
        `${name}: no width of its own: laid out at ${width}; set a width or data-viewport="<px>"`,
      );
    } else if (n.dataAttrs[FIXED_ATTR] !== undefined) {
      const w = Math.round(n.rect.width);
      out.push(
        n.dataAttrs[FIXED_ATTR] === 'fr'
          ? `${name}: its fr / % columns need a width (Penpot cannot hug them): fixed at ${w}px; set a width`
          : `${name}: no width and no content to size it: fixed at ${w}px (its column); set a width`,
      );
    } else if (n.dataAttrs[ANCHORED_ATTR] !== undefined && existing) {
      const hit = overlapping(existing, n.rect, { parentId });
      if (hit.length)
        out.push(
          `${name}: placed at its left/top page coordinates (${Math.round(n.rect.x)}, ${Math.round(n.rect.y)}), over ${hit.length} existing layer${hit.length === 1 ? '' : 's'}; drop left/top to place it beside them`,
        );
    }
  }
  return out;
}

/**
 * Re-pack the row of a page import with the boards' final sizes (after text
 * fitting and Penpot's text sizes): each row root and its layers move so the
 * boards sit `gap` apart from where the first one starts.
 */
function repackRow(
  tree: ReturnType<typeof buildTree>,
  nodes: readonly MeasuredNode[],
  gap: number,
): void {
  const row = nodes.filter((n) => n.parentIndex === null && n.dataAttrs[ROW_ATTR] !== undefined);
  if (row.length < 2) return;
  const byId = new Map(tree.shapes.map((s) => [s.id as string, s]));
  const kids = new Map<string, string[]>();
  for (const s of tree.shapes) {
    const p = (s as unknown as { parentId?: string }).parentId;
    if (p && p !== s.id) kids.set(p, [...(kids.get(p) ?? []), s.id]);
  }
  const box = (s: ShapeRecord | undefined) =>
    (s as unknown as { selrect?: { x: number; width: number } } | undefined)?.selrect;
  let cursor: number | null = null;
  for (const n of row) {
    const id = tree.nodeToShape.get(n.index);
    const root = id ? byId.get(id) : undefined;
    const sr = box(root);
    if (!root || !sr) continue;
    cursor ??= sr.x;
    const dx = cursor - sr.x;
    // the width Penpot's layout pass will give it (a hugging board)
    const width = laidOutSize(tree.shapes as never, root as never, 'h');
    if (Math.abs(dx) > 0.01) {
      const stack = [root.id as string];
      while (stack.length) {
        const sid = stack.pop()!;
        const s = byId.get(sid);
        if (!s) continue;
        Object.assign(s, moved(s, dx));
        stack.push(...(kids.get(sid) ?? []));
      }
    }
    cursor += slotWidth(width) + gap;
  }
}

/** `shape` moved by `dx` (selrect, points, path content, text positions). */
function moved(shape: ShapeRecord, dx: number): Partial<ShapeRecord> {
  const s = shape as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = s['selrect']
    ? { ...moveShape(s as unknown as Parameters<typeof moveShape>[0], dx, 0) }
    : {};
  const pd = s['positionData'];
  if (Array.isArray(pd))
    out['positionData'] = pd.map((e: Record<string, unknown>) =>
      typeof e['x'] === 'number' ? { ...e, x: (e['x'] as number) + dx } : e,
    );
  return out as Partial<ShapeRecord>;
}

/** A length in viewport-height units (`100vh`, `50dvh`, `vmin`). */
const VH_RE = /\d(?:\.\d+)?(?:[sld]?vh|vmin|vmax)\b/i;

/** `vh` in the markup: what it resolved against. */
function vhWarnings(html: string, width: number, height: number, page: boolean): string[] {
  if (!VH_RE.test(html.replace(/<!--[\s\S]*?-->/g, ''))) return [];
  return [
    page
      ? `vh units resolve against a ${width}×${height} screen (data-viewport="${width}x<height>" on <body> or the screen sets another height); the layers keep the px sizes`
      : `vh units resolve against a ${width}×${height} screen; the layers keep the px sizes`,
  ];
}

/**
 * The width of the viewport `buildShapesFromHtml` measures `html` in: what
 * its media queries and `vw` resolve against (a page import: `maxWidth`, the
 * first top-level `data-viewport`, `<body data-viewport>`, else 1440; else
 * `maxWidth` or the 2400 measuring default). Each artboard is laid out at
 * its own width inside it.
 */
export function measuringViewportWidth(
  html: string,
  ctx: Pick<BuildContext, 'topLevel' | 'maxWidth'>,
): number {
  return viewportWidth(ctx.topLevel === 'page' ? pageViewport(html, ctx.maxWidth) : ctx.maxWidth);
}

/** A page import's viewport: `maxWidth`, the first top-level `data-viewport`, `<body data-viewport>`, else 1440. */
function pageViewport(html: string, maxWidth: number | undefined): number {
  return maxWidth ?? viewportsIn(html)[0] ?? bodyViewport(html) ?? DEFAULT_PAGE_WIDTH;
}

/**
 * `BuildContext.topLevel` → what `measureHtml` lays the top level out with:
 * the viewport (a page import: the page width, a single top-level
 * `data-viewport` wins: media queries, `vw`), the top-level layout, the width
 * a top-level block takes without a width of its own (null: not reported),
 * and notes.
 */
function topLevelLayout(
  html: string,
  ctx: BuildContext,
  parentId: Uuid,
): {
  viewport: number | undefined;
  /** The measuring viewport's height (`vh`), when the mode sets one. */
  height?: number;
  tops?: MeasureInput['tops'];
  track: number | null;
  page?: { width: number; chosen: boolean };
  warnings: string[];
} {
  if (ctx.topLevel === 'page') {
    const viewports = viewportsIn(html);
    const body = bodyViewport(html);
    const width = ctx.maxWidth ?? body ?? DEFAULT_PAGE_WIDTH;
    const viewport = pageViewport(html, ctx.maxWidth);
    // a screen, not the 6000px measuring page: `100vh` is a screen's height
    const height = ctx.maxHeight ?? screenHeightIn(html, viewport);
    const warnings =
      viewports.length > 1 && ctx.maxWidth === undefined
        ? [
            `data-viewport ${viewports.join(', ')}: each element is laid out at its own width, but media queries and vw resolve against ${viewports[0]}px (the first); import screens of other widths separately when their CSS depends on it`,
          ]
        : [];
    warnings.push(...vhWarnings(html, viewport, height, true));
    const at =
      ctx.rootPosition ??
      (ctx.existingObjects
        ? placeFreeSpot(ctx.existingObjects, 0, 0, { parentId })
        : { x: 0, y: 0 });
    const attrs = bodyAttrs(html);
    return {
      viewport,
      height,
      tops: {
        mode: 'page',
        at,
        gap: PLACEMENT_GAP,
        page: width,
        docName: ctx.rootName ?? attrs.name ?? 'Page',
      },
      track: null,
      page: { width, chosen: body !== undefined || ctx.maxWidth !== undefined },
      warnings,
    };
  }
  const viewport = ctx.maxWidth;
  if (ctx.topLevel === 'hug') {
    const p = ctx.cssParent;
    const width = p
      ? p.layout
        ? Math.max(1, p.width - (p.padding?.left ?? 0) - (p.padding?.right ?? 0))
        : p.width
      : viewportWidth(viewport);
    // CSS stretches a block without a width across a plain board or a flex
    // column; a flex row or a grid cell sizes it otherwise.
    const stretch = !p?.layout || (p.layout === 'flex' && p.row === false);
    // vh: a screen of the viewport's width, not the 6000px measuring page
    const height = ctx.maxHeight ?? screenHeight(viewportWidth(viewport));
    return {
      viewport,
      height,
      tops: { mode: 'hug', width, stretch },
      track: viewportWidth(viewport),
      warnings: vhWarnings(html, viewportWidth(viewport), height, false),
    };
  }
  return { viewport, track: viewportWidth(viewport), warnings: [] };
}

/** Top-level elements measured as absolute (`MeasureInput.container`): static with `left`/`top`, or `fixed`. */
function placedWarnings(
  nodes: readonly MeasuredNode[],
  tree: ReturnType<typeof buildTree>,
  layout?: 'flex' | 'grid',
) {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.parentIndex !== null || n.dataAttrs['data-penpot-placed'] === undefined) continue;
    const id = tree.nodeToShape.get(n.index);
    const shape = id ? tree.shapes.find((s) => s.id === id) : undefined;
    const name = JSON.stringify(shape?.name ?? n.semanticTag);
    out.push(
      n.dataAttrs['data-penpot-placed'] === 'fixed'
        ? `${name}: position:fixed in a ${layout ? `${layout} board` : 'board without layout'}: placed as position:absolute in the board (Penpot has no viewport to fix it to)`
        : `${name}: left/top without position: placed as position:absolute (a board without layout has no flow)`,
    );
  }
  return out;
}

export async function buildShapesFromHtml(
  rawHtml: string,
  ctx: BuildContext,
): Promise<BuiltShapes> {
  const html = normalizeVarNames(rawHtml);
  const prevalidation = prevalidateHtml(html);
  if (prevalidation.errors.length > 0) {
    throw new Error(`htmlToChanges: ${prevalidation.errors.join(' ')}`);
  }
  const baseUrl = ctx.penpotBaseUrl?.replace(/\/+$/, '');
  // `data-typography`: laid out with the library typography's values (`build/typography.ts`).
  const typographies = resolveTypographies(
    html,
    ctx.typographies,
    ctx.fontCatalog ?? penpotFontCatalog(),
  );
  // `data-tokens`: laid out with the tokens' values (`tokens/data-tokens.ts`).
  const dataTokens = dataTokensCss(html, ctx.tokens);
  const typoFamilies = [
    ...new Set([
      ...[...typographies.resolved.values()].map((t) =>
        typographyFamily(t, ctx.fontCatalog ?? penpotFontCatalog()),
      ),
      ...dataTokens.families,
    ]),
  ];
  const extraCss = [typographies.css, dataTokens.css].filter(Boolean).join('\n');
  const fontsCss =
    ctx.fontsCss ??
    (baseUrl
      ? penpotFontsCss([html, ...typoFamilies.map(familyHint)].join('\n'), baseUrl, ctx.fontCatalog)
      : undefined);

  const parentId = (ctx.parentId ?? ROOT_ID) as Uuid;
  const page = ctx.topLevel === 'page';
  const layoutTops = topLevelLayout(html, ctx, parentId);
  const measureInput = {
    html,
    tokensCss: ctx.tokensCss,
    fontsCss,
    ...(extraCss ? { extraCss, extraFamilies: typoFamilies } : {}),
    autoLoadFonts: baseUrl ? false : ctx.autoLoadFonts,
    background: ctx.background,
    maxWidth: layoutTops.viewport,
    ...(layoutTops.tops ? { tops: layoutTops.tops } : {}),
    maxHeight: layoutTops.height ?? ctx.maxHeight,
    ...(baseUrl ? { network: { penpotBaseUrl: baseUrl } } : {}),
    ...(ctx.cssParent
      ? {
          container: {
            width: ctx.cssParent.width,
            height: ctx.cssParent.height,
            ...(ctx.cssParent.layout ? { layout: true } : {}),
            ...(ctx.cssParent.padding ? { padding: ctx.cssParent.padding } : {}),
          },
        }
      : {}),
  };
  const first = await measureHtml(measureInput);
  const { nodes: firstNodes, warnings: walkerWarnings } = first;
  let measured = first;

  const offsetFor = (list: MeasuredNode[]) => {
    // `topLevel: 'page'`: the rects are page coordinates already.
    if (page) return { x: 0, y: 0 };
    // Positioned top-level elements: their CSS coordinates in the parent box.
    // `rootOffset` is where the top-left of the nodes' boxes goes; the
    // walker's origin can lie further out (an svg's paths drawn outside its
    // viewport), so the nodes' own top-left is added back.
    if (ctx.cssParent && measured.placed) {
      const min = contentOrigin(list);
      return {
        x: ctx.cssParent.x + measured.origin.x + min.x,
        y: ctx.cssParent.y + measured.origin.y + min.y,
      };
    }
    if (ctx.rootPosition) return ctx.rootPosition;
    const size = contentSize(list);
    return ctx.existingObjects
      ? placeFreeSpot(ctx.existingObjects, size.width, size.height, { parentId })
      : { x: 0, y: 0 };
  };
  const build = (list: MeasuredNode[]) =>
    buildTree({
      nodes: list,
      pageId: ctx.pageId,
      rootOffset: offsetFor(list),
      // Undefined when the caller didn't name it: the builder then prefers the
      // top element's `data-name`.
      rootName: ctx.rootName,
      parentBoardId: parentId,
      ...(ctx.frameId ? { frameId: ctx.frameId } : {}),
      ...(ctx.preserveIds ? { preserveIds: true } : {}),
      ...(page
        ? { wrap: 'never' as const, pageCoordinates: true }
        : ctx.wrap
          ? { wrap: ctx.wrap }
          : {}),
      ...(ctx.fontCatalog ? { fontCatalog: ctx.fontCatalog } : {}),
      ...(ctx.tokens ? { tokens: ctx.tokens } : {}),
      ...(ctx.media ? { media: ctx.media } : {}),
      ...((ctx.renderer ?? ctx.textRenderer)
        ? { renderer: (ctx.renderer ?? ctx.textRenderer)! }
        : {}),
      typographies: {
        resolved: typographies.resolved,
        fileId: ctx.typographies?.fileId,
        names: (ctx.typographies?.typographies ?? []).map((t) =>
          [t.path, t.name].filter(Boolean).join(' / '),
        ),
      },
      ...(ctx.cssParent && measured.placed ? { rootsInBoard: true } : {}),
    });
  const measureTexts = (t: ReturnType<typeof buildTree>) =>
    measureTextJobs(t.shapes, t.textJobs, {
      baseUrl: baseUrl!,
      ...(ctx.penpotToken ? { token: ctx.penpotToken } : {}),
      ...(ctx.fontCatalog ? { catalog: ctx.fontCatalog } : {}),
      ...(ctx.textRenderer ? { renderer: ctx.textRenderer } : {}),
    });

  let nodes = firstNodes;
  let tree = build(nodes);
  let textWarnings = baseUrl ? await measureTexts(tree) : [];

  // Text fitting: lay out again with Penpot's text sizes (`build/text-fit.ts`).
  const overrides = baseUrl ? textFitOverrides(tree) : [];
  if (overrides.length) {
    const second = await measureHtml({ ...measureInput, sizeOverrides: overrides });
    const merged = mergeFittedNodes(firstNodes, second.nodes, tree);
    if (merged) {
      measured = second;
      nodes = merged;
      tree = build(nodes);
      textWarnings = await measureTexts(tree);
    }
  }
  if (page) repackRow(tree, nodes, PLACEMENT_GAP);

  return {
    shapes: tree.shapes,
    rootIds: tree.rootIds,
    rootShapeId: tree.rootShapeId,
    rootShapeName: tree.rootShapeName,
    nodeToShape: tree.nodeToShape,
    shapeToNode: tree.shapeToNode,
    warnings: [
      ...prevalidation.warnings,
      ...walkerWarnings,
      ...tree.warnings,
      ...layoutTops.warnings,
      ...viewportWidthWarnings(nodes, tree, layoutTops.track),
      ...contentBoxWarnings(nodes, tree),
      ...(ctx.topLevel
        ? pageWarnings(
            nodes,
            tree,
            layoutTops.page ?? { width: 0, chosen: true },
            ctx.existingObjects,
            parentId,
          )
        : []),
      ...placedWarnings(nodes, tree, ctx.cssParent?.layout),
      ...textWarnings,
    ],
    measured: nodes,
    referencedTokens: tree.referencedTokens,
    groupIds: tree.groupIds,
  };
}

/**
 * Translate an HTML document into Penpot `update-file` changes: one
 * `add-obj` per shape (parents first; roots appended on top of their new
 * siblings unless `ctx.index` is given) and a final `reg-objects` for the
 * roots and groups so Penpot recomputes their bounds.
 *
 * The caller sends the changes (and supplies `revn`/`vern`). Media uploads
 * are separate (`upload_media`).
 */
export async function htmlToChanges(html: string, ctx: BuildContext): Promise<ChangeBundle> {
  const built = await buildShapesFromHtml(html, ctx);
  const groupIds = built.groupIds;
  const addChanges = shapesToAddChanges(built.shapes, ctx.pageId, {
    rootIds: built.rootIds,
    ...(ctx.index !== undefined ? { index: ctx.index } : {}),
  });
  const regChange = regObjectsChange(ctx.pageId, [...built.rootIds, ...groupIds]);
  return {
    changes: [...addChanges, regChange],
    rootShapeId: built.rootShapeId,
    rootIds: built.rootIds,
    rootShapeName: built.rootShapeName,
    createdShapeIds: built.shapes.map((s) => s.id),
    shapes: built.shapes,
    warnings: built.warnings,
    referencedTokens: built.referencedTokens,
  };
}
