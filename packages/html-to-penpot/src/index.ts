import type { Uuid } from '@penpot-tools/converter/types';
import { penpotFontCatalog } from '@penpot-tools/penpot-text';
import {
  DEFAULT_VIEWPORT_WIDTH,
  familyHint,
  measureHtml,
  viewportWidth,
  type MeasureInput,
} from './measure/headless';
import { bodyViewport, VIEWPORT_ATTR, viewportsIn } from './measure/tops';
import { prevalidateHtml } from './measure/prevalidate';
import { buildTree, ROOT_ID } from './build/tree';
import { measureTextJobs } from './build/measure-texts';
import { mergeFittedNodes, textFitOverrides } from './build/text-fit';
import { penpotFontsCss } from './build/fonts';
import { PLACEMENT_GAP, placeFreeSpot } from './build/placement';
import { isFixedLength } from './layout/layout-item';
import { regObjectsChange, shapesToAddChanges } from './changes/builder';
import { resolveTypographies, typographyFamily } from './build/typography';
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
export {
  buildTree,
  ROOT_ID,
  type BuildTreeInput,
  type BuildTreeResult,
  type TextJob,
} from './build/tree';
export { measureTextJobs } from './build/measure-texts';
export { placeFreeSpot, PLACEMENT_GAP } from './build/placement';
export { penpotFontsCss, familiesInHtml } from './build/fonts';
export { inferGrowType, buildText } from './build/text';
export { textGrowForSizing, type TextSizingFacts } from './layout/layout-item';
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
export { shapesToAddChanges, regObjectsChange } from './changes/builder';

/** Content bounds of the measured nodes (what the root board will cover). */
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
  page: boolean,
): string[] {
  if (viewport === null) return [];
  const out: string[] = [];
  for (const n of nodes) {
    if (n.parentIndex !== null || isFixedLength(n.authored?.['width'])) continue;
    // a screen laid out at its own width
    if (n.dataAttrs[VIEWPORT_ATTR] !== undefined) continue;
    if (Math.abs(n.rect.width - viewport) > 0.5) continue;
    const id = tree.nodeToShape.get(n.index);
    const shape = id ? tree.shapes.find((s) => s.id === id) : undefined;
    // An auto-width text sizes itself from its content in Penpot.
    if (!shape || (shape as { growType?: string }).growType === 'auto-width') continue;
    const name = JSON.stringify(shape.name);
    const rel = n.authored?.['width'];
    out.push(
      !page
        ? `${name}: no width set: it took the ${viewport}px import viewport; set a width (or width:fit-content)`
        : rel
          ? `${name}: width:${rel} took the ${viewport}px import viewport; set a width, or data-viewport="<px>" (the screen width it fills)`
          : `${name}: no width set: its content filled the ${viewport}px import viewport; set a width`,
    );
  }
  return out;
}

/**
 * `BuildContext.topLevel` → what `measureHtml` lays the top level out with:
 * the viewport (a single `data-viewport` of a page import is also the
 * viewport: media queries, `vw`), the top-level layout, the width a
 * top-level element without a `data-viewport` can take (null: none is
 * reported), and notes.
 */
function topLevelLayout(
  html: string,
  ctx: BuildContext,
  parentId: Uuid,
): {
  viewport: number | undefined;
  tops?: MeasureInput['tops'];
  track: number | null;
  warnings: string[];
} {
  if (ctx.topLevel === 'page') {
    const viewports = viewportsIn(html);
    const body = bodyViewport(html);
    const track = ctx.maxWidth ?? body ?? DEFAULT_VIEWPORT_WIDTH;
    const viewport = ctx.maxWidth ?? viewports[0];
    const warnings =
      viewports.length > 1 && ctx.maxWidth === undefined
        ? [
            `data-viewport ${viewports.join(', ')}: each element is laid out at its own width, but media queries and vw resolve against ${viewports[0]}px (the first); import screens of other widths separately when their CSS depends on it`,
          ]
        : [];
    const at =
      ctx.rootPosition ??
      (ctx.existingObjects
        ? placeFreeSpot(ctx.existingObjects, 0, 0, { parentId })
        : { x: 0, y: 0 });
    return {
      viewport,
      tops: { mode: 'page', at, gap: PLACEMENT_GAP, track },
      // `<body data-viewport>` / `maxWidth`: the author chose the width
      track: body !== undefined || ctx.maxWidth !== undefined ? null : track,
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
    return { viewport, tops: { mode: 'hug', width }, track: viewportWidth(viewport), warnings: [] };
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
  const typoFamilies = [
    ...new Set(
      [...typographies.resolved.values()].map((t) =>
        typographyFamily(t, ctx.fontCatalog ?? penpotFontCatalog()),
      ),
    ),
  ];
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
    ...(typographies.css ? { extraCss: typographies.css, extraFamilies: typoFamilies } : {}),
    autoLoadFonts: baseUrl ? false : ctx.autoLoadFonts,
    background: ctx.background,
    maxWidth: layoutTops.viewport,
    ...(layoutTops.tops ? { tops: layoutTops.tops } : {}),
    maxHeight: ctx.maxHeight,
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
      ...viewportWidthWarnings(nodes, tree, layoutTops.track, page),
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
