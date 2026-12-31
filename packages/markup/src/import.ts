/**
 * `planMarkupImport`: plain web HTML → new layers (no ids, no diff). Wraps
 * html-to-penpot's builder (Chromium lays the page out, boxes are copied).
 *
 * - On the page (html-to-penpot `topLevel: 'page'`): artboards (an authored
 *   width, `data-viewport`, components) are boards of their own, side by
 *   side; a flowing document (blocks without a width) is one page board. On
 *   top, from a free spot right of the existing content unless `position`.
 * - Into a board (`parentId`): every top-level element is its own child of
 *   the board, in document order. A flex board takes them as its last items
 *   (CSS append), a grid board in its next free cells (reading order), any
 *   other board on top.
 * - `index` / `above` / `below`: `edit`'s placement (penpot-edit
 *   `placementIndex`): visual order in a flex board, layer order elsewhere.
 */
import {
  buildShapesFromHtml,
  measuringViewportWidth,
  regObjectsChange,
  shapesToAddChanges,
  type BuildContext,
  type MeasuredNode,
  type TokenCatalog,
} from '@penpot-tools/html-to-penpot';
import { cssVarIdent } from '@penpot-tools/converter/tokens';
import {
  appliableAttrs,
  assignGridCell,
  type GridCellPlace,
  capturePreconditions,
  PlanContext,
  placementIndex,
  planLinkMatching,
  diffOf,
  fixFlexSizing,
  hugAxesToFix,
  isTokenType,
  resolveTokens,
  simulate,
  tokensInScope,
  TOKEN_TYPE_INFO,
  type Change,
  type LinkReport,
  type LinkMatchingOptions,
  type ReplicaFile,
  type TokenAttr,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import {
  boxOf,
  childrenOf,
  frameIdFor,
  isRowFlex,
  layoutOf,
  pageObjects,
  rootIdOf,
  type Rec,
} from './shapes.ts';
import { parseStyle } from './css.ts';
import type { MapContext } from './map.ts';
import { reconcileStrokes } from './strokes.ts';
import { ATTR, parseSizing } from './dialect.ts';
import { parseHtml, serializeNodes } from './html.ts';
import {
  authoredCopySize,
  extractInstances,
  fillAxes,
  INSTANCE_ATTR,
  planInstanceSlots,
  type InstanceReport,
  type InstanceSpec,
} from './instances.ts';
import { gridPlaceOf, MarkupError, tokenResolver } from './patch.ts';
import {
  DECL_ATTR,
  declarationSteps,
  declaredFile,
  extractDeclarations,
  type Declarations,
} from './declare.ts';

export interface MarkupImportInput {
  file: ReplicaFile;
  pageId: Uuid;
  /** Board to import into (default: the page). */
  parentId?: Uuid;
  /** Page-absolute top-left of the new board. Default: a free spot right of the existing content. */
  position?: { x: number; y: number };
  markup: string;
  /** Name of the new board (default: the top element's data-name); one top-level element only inside a board. */
  name?: string;
  /**
   * Where the new layers land among the parent's children, as `edit`'s
   * Placement: in a flex board visual order (0 = first item, -1 = last,
   * default last), elsewhere layer order (default on top). One of the three.
   */
  index?: number;
  /** Right before this sibling in a flex board, right in front of it elsewhere. */
  above?: Uuid;
  /** Right after this sibling in a flex board, right behind it elsewhere. */
  below?: Uuid;
  /**
   * Into a grid board: the first root's cell (1-based `{row, column,
   * rowSpan?, columnSpan?}` or `{area}`); the others take the next free cells.
   */
  cell?: GridCellPlace;
  /**
   * Penpot instance: measure with its fonts, size texts with penpot-text, for
   * the renderer the user's editor runs (`writeRenderer`; default `wasm`).
   */
  penpot?: { baseUrl: string; token?: string; renderer?: 'wasm' | 'svg' };
  /** Linked libraries, for `data-component` of library components. */
  libraries?: readonly ReplicaFile[];
  /** Extra builder options (tokens CSS, fonts CSS, …). */
  build?: Partial<
    Omit<BuildContext, 'pageId' | 'parentId' | 'frameId' | 'rootName' | 'rootPosition' | 'index'>
  >;
}

/** Gap left between the existing content and an imported board (when placing inside a board). */
export const IMPORT_GAP = 100;

/** Right of the parent's children, top-aligned with them (used inside boards). */
export function freeSpot(objects: Record<string, Rec>, parentId: Uuid): { x: number; y: number } {
  const kids = childrenOf(objects as never, parentId);
  const parent = objects[parentId];
  const isRoot = parent && parent['parentId'] === parent['id'];
  if (!kids.length) {
    if (!parent || isRoot) return { x: 0, y: 0 };
    const b = boxOf(parent as never);
    return { x: b.x, y: b.y };
  }
  let maxX = -Infinity;
  let minY = Infinity;
  for (const id of kids) {
    const b = boxOf(objects[id] as never);
    maxX = Math.max(maxX, b.x + b.width);
    minY = Math.min(minY, b.y);
  }
  return { x: Math.round(maxX + IMPORT_GAP), y: Math.round(minY) };
}

/**
 * The file's tokens for the builder: `var(--x)` links only to one of these,
 * of a type that fits the attribute, on a layer that accepts it (Penpot's
 * `apply-token` rules, from penpot-edit).
 */
export function tokenCatalogOf(file: ReplicaFile): TokenCatalog {
  const seen = new Set<string>();
  const tokens: TokenCatalog['tokens'][number][] = [];
  const resolved = resolvedTokens(file);
  const active = new Set(resolveTokens(file).keys());
  for (const t of tokensInScope(file, { scope: 'all' })) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    const r = resolved.get(t.name);
    const value = r ? tokenCssValue(r) : null;
    const css = r && t.type === 'typography' ? typographyCss(r.resolved) : null;
    tokens.push({
      name: t.name,
      type: t.type,
      attrs: isTokenType(t.type) ? TOKEN_TYPE_INFO[t.type].all : [],
      ...(value !== null ? { value } : {}),
      ...(css ? { css } : {}),
      ...(active.has(t.name) ? {} : { inactive: true }),
    });
  }
  return {
    tokens,
    appliable: (attrs, shape, parentHasLayout) =>
      appliableAttrs(attrs as TokenAttr[], shape, parentHasLayout),
  };
}

const PX_TYPES = new Set([
  'spacing',
  'sizing',
  'dimensions',
  'border-radius',
  'stroke-width',
  'font-size',
  'letter-spacing',
]);

/**
 * A resolved typography token as the CSS declarations it stands for (what
 * `data-tokens="typography:…"` lays an import out with), or null.
 */
function typographyCss(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const t = v as Record<string, unknown>;
  const out: Record<string, string> = {};
  const fams = Array.isArray(t['fontFamily']) ? (t['fontFamily'] as string[]) : [];
  if (fams.length)
    out['font-family'] = fams.map((f) => (/[\s,]/.test(f) ? JSON.stringify(f) : f)).join(', ');
  if (typeof t['fontSize'] === 'number') out['font-size'] = `${t['fontSize']}px`;
  if (typeof t['fontWeight'] === 'string') {
    const parts = t['fontWeight'].trim().split(/\s+/);
    const w = parts.find((p) => /^\d+$/.test(p));
    if (w) out['font-weight'] = w;
    out['font-style'] = parts.includes('italic') ? 'italic' : 'normal';
  }
  if (typeof t['lineHeight'] === 'number') out['line-height'] = String(t['lineHeight']);
  if (typeof t['letterSpacing'] === 'number') out['letter-spacing'] = `${t['letterSpacing']}px`;
  if (typeof t['textCase'] === 'string') out['text-transform'] = t['textCase'];
  if (typeof t['textDecoration'] === 'string')
    out['text-decoration-line'] =
      t['textDecoration'] === 'strike-through' ? 'line-through' : t['textDecoration'];
  for (const k of Object.keys(out)) if (/[;{}]/.test(out[k]!)) delete out[k];
  return Object.keys(out).length ? out : null;
}

/** A resolved token as a CSS value (px for dimension types), or null when it has none. */
export function tokenCssValue(t: { type: string; resolved: unknown }): string | null {
  const v = t.resolved;
  let css: string | null = null;
  if (typeof v === 'number') css = PX_TYPES.has(t.type) ? `${v}px` : String(v);
  else if (typeof v === 'string') css = /^-?[\d.]+$/.test(v) && PX_TYPES.has(t.type) ? `${v}px` : v;
  else if (Array.isArray(v) && t.type === 'font-family')
    css = (v as string[]).map((f) => (/[\s,]/.test(f) ? JSON.stringify(f) : f)).join(', ');
  return css === null || /[;{}]/.test(css) ? null : css;
}

/**
 * `:root { --<css name>: <resolved value> }` for the file's tokens, so a
 * `var(--x)` the builder links is laid out (and filled) with the token's own
 * value, not the author's fallback.
 */
/** Resolved tokens by name: active sets win; tokens only in inactive sets keep their value. */
function resolvedTokens(file: ReplicaFile) {
  return new Map([...resolveTokens(file, { scope: 'all' }), ...resolveTokens(file)]);
}

export function tokensCssOf(file: ReplicaFile): string {
  const decls: string[] = [];
  for (const t of resolvedTokens(file).values()) {
    const css = tokenCssValue(t);
    if (css !== null) decls.push(`  --${cssVarIdent(t.name)}: ${css};`);
  }
  return decls.length ? `:root {\n${decls.join('\n')}\n}` : '';
}

export interface MarkupImportPlan extends WritePlan {
  /** Where each root landed, one line per root (`"Name" id: item 3 of 3 of flex row "Target"`). */
  landed: string[];
  /** Component copies made from `data-component` elements (absent when none). */
  instances?: InstanceReport;
  /**
   * Components and variant sets declared with `data-main` / `data-variants`
   * (absent when none): `component "Icon / Wave" <id> (main <id>)`,
   * `variant set <id> · Button: Kind=Primary|Ghost · Kind=Primary (component <id>, main <id>); …`.
   */
  components?: string[];
}

export async function planMarkupImport(input: MarkupImportInput): Promise<MarkupImportPlan> {
  const plan = await planImport(input);
  // The builder warns a root that spans the measuring viewport; a root that
  // fills its flex/grid board (a stretched copy…) takes the board's width instead.
  if (!plan.warnings.some((w) => w.includes(': no width set: it took the '))) return plan;
  const sim = simulate(input.file, plan.changes, plan.intents ? { intents: plan.intents } : {});
  const objects = pageObjects(sim.post, input.pageId);
  const filled = plan.rootIds
    .map((id) => objects[id])
    .filter((s) => s?.['layoutItemHSizing'] === 'fill')
    .map((s) => `${JSON.stringify(String(s!['name']))}: no width set: it took the `);
  plan.warnings = plan.warnings.filter((w) => !filled.some((p) => w.startsWith(p)));
  return plan;
}

/** An element's computed grid placement (what its CSS, rules included, gives it), `auto` left out. */
function computedGridDecls(style: Record<string, string | undefined>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [prop, key] of [
    ['grid-row-start', 'gridRowStart'],
    ['grid-row-end', 'gridRowEnd'],
    ['grid-column-start', 'gridColumnStart'],
    ['grid-column-end', 'gridColumnEnd'],
  ] as const) {
    const v = style[key]?.trim();
    if (v && v !== 'auto') out.set(prop, v);
  }
  return out;
}

/**
 * The viewport width `planMarkupImport` lays `markup` out in (media queries,
 * `vw`): on the page its `data-viewport`, else 1440; into a board that
 * board's width (`boardWidth`): the board is the screen.
 */
export function importViewportWidth(markup: string, boardWidth?: number): number {
  return boardWidth === undefined
    ? measuringViewportWidth(markup, { topLevel: 'page' })
    : measuringViewportWidth(markup, { topLevel: 'hug', maxWidth: screenOf(boardWidth) });
}

/** A board's width as a measuring viewport (whole CSS px, at least 1). */
function screenOf(width: unknown): number {
  const w = Number(width);
  return Number.isFinite(w) ? Math.max(1, Math.round(w)) : 1;
}

async function planImport(input: MarkupImportInput): Promise<MarkupImportPlan> {
  const { file, pageId } = input;
  const objects = pageObjects(file, pageId);
  const rootId = rootIdOf(objects);
  const parentId = input.parentId ?? rootId;
  const parent = objects[parentId];
  if (!parent) throw new Error(`parent ${parentId} is not a layer of page ${pageId}`);
  const intoBoard = parentId !== rootId;
  if (intoBoard && parent['type'] !== 'frame' && parent['type'] !== 'group')
    throw new Error(
      `target "${String(parent['name'])}" ${parentId} is a ${String(parent['type'])}: import into a board or a group (Penpot draws no children of a ${String(parent['type'])})`,
    );
  const flex = parent['layout'] === 'flex';
  const reverse = flex && String(parent['layoutFlexDir'] ?? 'row').endsWith('reverse');
  const grid = parent['layout'] === 'grid';
  const given = [input.index, input.above, input.below].filter((x) => x !== undefined).length;
  if (given > 1) throw new Error('give only one of index, above, below');
  // a cell outside a grid: the import still happens, without it
  const ignoredCell =
    input.cell && !grid
      ? `cell: ${intoBoard ? `"${String(parent['name'])}" ${parentId}` : 'the page'} is not a grid board; the cell is ignored`
      : undefined;
  // Final slot in the parent's `shapes`, with `edit`'s semantics (it refuses a
  // non-integer index or a sibling that is not a child of the parent).
  const ctx = new PlanContext(file, pageId);
  const at = placementIndex(
    ctx,
    parentId,
    {
      ...(input.index !== undefined ? { index: input.index } : {}),
      ...(input.above !== undefined ? { above: input.above } : {}),
      ...(input.below !== undefined ? { below: input.below } : {}),
    },
    [],
  );
  // On the page the builder finds a free spot itself (`existingObjects`);
  // inside a board we place right of its children.
  const position = input.position ?? (intoBoard ? freeSpot(objects as never, parentId) : undefined);
  const tokensCss = tokensCssOf(file);
  // `data-component` elements → empty slots the size of the copy (instances.ts)
  const warnings: string[] = ignoredCell ? [ignoredCell] : [];
  let markup = input.markup;
  let specs: InstanceSpec[] = [];
  let decls: Declarations | null = null;
  const intoSet = intoBoard && parent['isVariantContainer'] === true;
  if (/data-(component|variant|main)/i.test(markup) || intoSet) {
    const parsed = parseHtml(markup);
    const before = serializeNodes(parsed.nodes);
    // `data-main` / `data-variants`: new components (declare.ts)
    if (/data-(main|variants)/i.test(markup) || intoSet) {
      const errors: string[] = [];
      decls = extractDeclarations(
        parsed.nodes,
        { file, pageId, ...(intoSet ? { intoSet: parentId } : {}) },
        errors,
        warnings,
      );
      if (errors.length) throw new MarkupError(errors);
    }
    specs = extractInstances(
      parsed.nodes,
      {
        ...(decls ? { declared: decls.elements } : {}),
        file: decls ? declaredFile(file, pageId, decls) : file,
        ...(input.libraries ? { libraries: input.libraries } : {}),
        topLayout: {
          layout: intoBoard ? layoutOf(parent as never) : null,
          row: isRowFlex(parent as never),
        },
        mode: 'import',
      },
      warnings,
    );
    const after = serializeNodes(parsed.nodes);
    if (after !== before) markup = after;
  }
  const buildCtx: BuildContext = {
    autoLoadFonts: !input.penpot,
    tokens: tokenCatalogOf(file),
    typographies: { fileId: file.id, typographies: Object.values(file.data.typographies ?? {}) },
    ...(tokensCss ? { tokensCss } : {}),
    ...input.build,
    pageId,
    parentId,
    frameId: frameIdFor(objects, parentId),
    existingObjects: objects as never,
    // Every top-level element is its own layer, hugging its content where its
    // CSS gives it no width: on the page a board of its own, side by side
    // (left/top = page coordinates); into a board one child of it each.
    topLevel: intoBoard ? ('hug' as const) : ('page' as const),
    ...(intoBoard ? { wrap: 'never' as const } : {}),
    // into a board, that board is the screen: media queries and vw resolve
    // against its width (a 375px phone board takes the mobile CSS)
    ...(intoBoard && input.build?.maxWidth === undefined
      ? { maxWidth: screenOf(parent['width']) }
      : {}),
    ...(input.penpot
      ? {
          penpotBaseUrl: input.penpot.baseUrl,
          ...(input.penpot.token ? { penpotToken: input.penpot.token } : {}),
          ...(input.penpot.renderer ? { textRenderer: input.penpot.renderer } : {}),
        }
      : {}),
    ...(input.name ? { rootName: input.name } : {}),
    ...(position ? { rootPosition: position } : {}),
    // Positioned elements keep their CSS coordinates in the board
    // (`left/top/right/bottom` against it). A board without layout has no
    // flow; in a flex / grid board only absolute / fixed ones are positioned
    // (layout items with `layoutItemAbsolute`), the others are its items.
    ...(intoBoard && parent['type'] === 'frame' && !input.position
      ? {
          cssParent: {
            ...boxOf(parent as never),
            ...(flex || grid
              ? {
                  layout: flex ? ('flex' as const) : ('grid' as const),
                  padding: paddingOf(parent),
                  ...(flex ? { row: isRowFlex(parent as never) } : {}),
                }
              : {}),
          },
        }
      : {}),
  };
  const built = await buildShapesFromHtml(markup, buildCtx);
  const changes = [
    ...shapesToAddChanges(built.shapes, pageId, { rootIds: built.rootIds }),
    regObjectsChange(pageId, [...built.rootIds, ...built.groupIds]),
  ] as unknown as Change[];
  const rootIds = (built.rootIds ?? [built.rootShapeId]) as Uuid[];
  const rootSet = new Set<string>(rootIds);
  const nodeOf = (id: string) => built.measured[built.shapeToNode.get(id as Uuid) ?? -1];
  // data-strokes: the strokes after the first, as the editable markup prints them
  {
    const errors: string[] = [];
    for (const c of changes as unknown as Array<Record<string, unknown>>) {
      if (c['type'] !== 'add-obj') continue;
      const value = nodeOf(c['id'] as string)?.dataAttrs[ATTR.strokes];
      if (value === undefined) continue;
      const obj = c['obj'] as Rec;
      const ctx = {
        label: `"${String(obj['name'])}"`,
        size: { width: Number(obj['width'] ?? 0), height: Number(obj['height'] ?? 0) },
        errors,
        warnings,
      } as unknown as MapContext;
      const extras = reconcileStrokes(value, undefined, [], ctx);
      if (extras) obj['strokes'] = [...((obj['strokes'] as Rec[] | undefined) ?? []), ...extras];
    }
    if (errors.length) throw new MarkupError(errors);
  }
  if (decls)
    mainsKeepTheirSize(
      changes,
      nodeOf,
      built.measured,
      objects as Record<string, Rec>,
      new Set(decls.sets.map((s) => s.key as string)),
    );
  /** Absolute / fixed roots of a flex / grid target: out of its flow. */
  const positioned = new Set<string>();
  // Measured at the top of the page, the roots knew no flex/grid parent: what
  // their CSS makes `fill` in the target (`flex:1`, `align-self:stretch`, `%`)
  // is set here, and the layout pass sizes them from the board (copies: their
  // override does it, `planInstanceSlots`).
  if (flex || grid) {
    const into = {
      layout: flex ? ('flex' as const) : ('grid' as const),
      row: isRowFlex(parent as never),
    };
    for (const c of changes as unknown as Array<Record<string, unknown>>) {
      if (c['type'] !== 'add-obj' || !rootSet.has(c['id'] as string)) continue;
      const node = nodeOf(c['id'] as string);
      if (!node) continue;
      const obj = c['obj'] as Rec;
      const pos = node.computedStyle.position;
      // z-index orders layout items (flex items take it unpositioned too).
      const z = parseInt(node.computedStyle.zIndex ?? '', 10);
      if (Number.isFinite(z) && z !== 0) obj['layoutItemZIndex'] = z;
      if (pos === 'absolute' || pos === 'fixed') {
        // Out of the flow, where the browser drew it in the board.
        positioned.add(c['id'] as string);
        obj['layoutItemAbsolute'] = true;
        continue;
      }
      if (node.dataAttrs[INSTANCE_ATTR] !== undefined) continue;
      const fill = fillAxes(parseStyle(node.inlineStyle ?? ''), into);
      if (fill.w) obj['layoutItemHSizing'] = 'fill';
      if (fill.h) obj['layoutItemVSizing'] = 'fill';
    }
  }
  // Roots in document order (the builder emits shapes in DOM order). Children
  // land in the lists their parents already declare; only roots get an index.
  // A flex row/column lays out the last of `shapes` first, so each root goes
  // to the same slot (the next one ends up before it in `shapes`, after it on
  // screen); reversed flex directions and layer order take consecutive slots.
  // Without a placement, outside a layout, roots are appended (on top).
  //
  // In a flex / grid target the absolute roots come after the in-flow ones:
  // out of the flow their slot is only their paint order, and the browser
  // paints a positioned element above in-flow siblings. Each root goes to
  // `at` + the roots already inserted that end up before it, so the final
  // `shapes` segment is that order (reversed for a flex row/column, which
  // lays out and paints from the end of `shapes`).
  const placeRoots = given > 0 || flex || grid;
  if (placeRoots) {
    const late = (id: string) => (positioned.has(id) ? 1 : 0);
    const order = rootIds
      .map((id, i) => ({ id: id as string, i }))
      .sort((a, b) => late(a.id) - late(b.id) || a.i - b.i)
      .map((r) => r.id);
    const segment = flex && !reverse ? [...order].reverse() : order;
    const rank = new Map(segment.map((id, k) => [id, k]));
    const inserted: number[] = [];
    for (const c of changes as unknown as Array<Record<string, unknown>>) {
      if (c['type'] !== 'add-obj' || !rootSet.has(c['id'] as string)) continue;
      const r = rank.get(c['id'] as string) ?? inserted.length;
      c['index'] = at + inserted.filter((k) => k < r).length;
      inserted.push(r);
    }
  }
  warnings.push(...built.warnings);
  // (a flowing document's page board takes the name)
  const tookName = built.shapes.some(
    (sh) => rootSet.has(sh.id as string) && sh.name === input.name,
  );
  if (input.name && rootIds.length > 1 && !tookName)
    warnings.push(
      `name "${input.name}" was not used: ${rootIds.length} top-level elements were imported, each named by its data-name`,
    );
  let all = changes;
  if (grid) {
    // Per root, in document order (as `edit` reparents): the `cell` argument
    // (first root), else the cell its own grid-row / grid-column / grid-area
    // name (as a patch reads them: an invalid declaration is dropped, a
    // taken cell gives the nearest free one, both warned), else the next
    // free auto cell.
    ctx.emit(...changes);
    let first = true;
    for (const c of changes as unknown as Array<Record<string, unknown>>)
      if (c['type'] === 'add-obj' && rootSet.has(c['id'] as string)) {
        const id = c['id'] as Uuid;
        const node = built.measured[built.shapeToNode.get(id) ?? -1];
        const label = `"${String((c['obj'] as Rec | undefined)?.['name'] ?? id)}"`;
        const at =
          first && input.cell
            ? input.cell
            : node
              ? gridPlaceOf(
                  computedGridDecls(
                    node.computedStyle as unknown as Record<string, string | undefined>,
                  ),
                  ctx.shape(parentId) as Rec | undefined,
                  (m) => warnings.push(`${label}: ${m}`),
                  node.inlineStyle,
                )
              : undefined;
        assignGridCell(ctx, parentId, id, undefined, at);
        first = false;
      }
    warnings.push(...ctx.warnings);
    all = ctx.changes;
  } else if (flex) {
    // Roots filling an axis the target hugs (copies: their planned sizing):
    // the editor's rule, the target turns fixed (warned).
    const slotSpecs = new Map(specs.map((x) => [x.key as string, x]));
    const sized = changes.map((c0) => {
      const c = c0 as unknown as Record<string, unknown>;
      if (c['type'] !== 'add-obj' || !rootSet.has(c['id'] as string)) return c0;
      const spec = slotSpecs.get(nodeOf(c['id'] as string)?.dataAttrs[INSTANCE_ATTR] ?? '');
      if (!spec?.sizing.w && !spec?.sizing.h) return c0;
      const obj = { ...(c['obj'] as Rec) };
      if (spec.sizing.w) obj['layoutItemHSizing'] = spec.sizing.w;
      if (spec.sizing.h) obj['layoutItemVSizing'] = spec.sizing.h;
      return { ...c, obj } as unknown as Change;
    });
    ctx.emit(...sized);
    fixFlexSizing(ctx, parentId);
    const extra = ctx.changes.slice(sized.length);
    if (extra.length) {
      warnings.push(...ctx.warnings);
      all = [...changes, ...extra];
    }
  }
  const finish = (plan: MarkupImportPlan, post: ReplicaFile): MarkupImportPlan => {
    const objects = pageObjects(post, pageId);
    fixHugsAroundFills(plan, objects);
    if (flex || grid) zOrderNotes(objects, parentId, positioned, plan.warnings);
    return plan;
  };
  if (specs.length || decls) {
    const plan = await importWithInstances(
      input,
      all,
      built,
      specs,
      warnings,
      parentId,
      rootId,
      decls,
    );
    const post = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {}).post;
    return finish(plan, post);
  }
  const sim = simulate(file, all);
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  return finish(
    {
      changes: all,
      inverse: sim.inverse,
      preconditions: capturePreconditions(
        file,
        pageId,
        [parentId],
        preconditionAttrs(flex, grid, given > 0),
      ),
      diff: diffOf(file, sim.post, all),
      warnings,
      rootIds,
      landed: landedLines(pageObjects(sim.post, pageId), parentId, rootIds, rootId),
    },
    sim.post,
  );
}

/** The new layers go to a given slot of their parent (index / above / below). */
const slotted = (input: MarkupImportInput) =>
  input.index !== undefined || input.above !== undefined || input.below !== undefined;

/**
 * What the import relies on in its parent. Its children list only when the
 * new layers go to a given slot (index / above / below): appended ones
 * (`add-obj` without index) merge with layers someone else added meanwhile,
 * so a shape the user draws while the import is measured never refuses it.
 */
function preconditionAttrs(flex: boolean, grid: boolean, inSlot: boolean): string[] {
  const shapes = inSlot ? ['shapes'] : [];
  if (grid) return [...shapes, 'layoutGridCells'];
  if (flex) return [...shapes, 'layoutItemHSizing', 'layoutItemVSizing'];
  return shapes;
}

/**
 * The variants of a set never take `fill` from how the browser laid them
 * out (stretched to the tallest one, `align-items`' default): Penpot drops
 * `fill` / `fix` from a copy root, so a stretched variant left its copies
 * fixed at the size Chromium measured while the main itself hugged. They are
 * measured unstretched (`fit-content` defaults, declare.ts
 * `unstretchedVariants`); here a variant hugs (`auto`, a board with a
 * layout) or keeps its size, and a `fill` its own CSS asks for (`flex:1`,
 * `align-self:stretch`, `%` — from a class too —, `data-sizing`) is set:
 * a class's `align-self:stretch` does not beat the `fit-content` default in
 * the browser, so the layout pass stretches it. Other mains keep what the
 * browser drew (a card main in a column is as wide as the column).
 */
function mainsKeepTheirSize(
  changes: readonly Change[],
  nodeOf: (id: string) => MeasuredNode | undefined,
  measured: readonly MeasuredNode[],
  objects: Record<string, Rec>,
  sets: ReadonlySet<string>,
): void {
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'add-obj') continue;
    const node = nodeOf(c['id'] as string);
    if (!node || node.dataAttrs[DECL_ATTR] === undefined) continue;
    const obj = c['obj'] as Rec;
    if (sets.has(node.dataAttrs[DECL_ATTR]!)) continue;
    const parentNode = node.parentIndex !== null ? measured[node.parentIndex] : undefined;
    const inSet = parentNode
      ? sets.has(parentNode.dataAttrs[DECL_ATTR] ?? '')
      : objects[obj['parentId'] as string]?.['isVariantContainer'] === true;
    if (!inSet) continue;
    const explicit = explicitFill(node, parentNode);
    const parentLayout = /flex|grid/.test(parentNode?.computedStyle.display ?? '');
    const hug = obj['layout'] === 'flex' || obj['layout'] === 'grid' ? 'auto' : 'fix';
    const asked = parseSizing(node.dataAttrs[ATTR.sizing]);
    for (const [axis, key, own] of [
      ['w', 'layoutItemHSizing', asked?.[0]],
      ['h', 'layoutItemVSizing', asked?.[1]],
    ] as const) {
      if (own) continue;
      if (obj[key] === 'fill' && !explicit[axis]) obj[key] = hug;
      else if (explicit[axis] && obj[key] !== 'fill' && parentLayout) obj[key] = 'fill';
    }
  }
}

/**
 * Axes the element's CSS fills in its parent (computed values: a class
 * counts): `data-sizing` fill, a `%` size, growing on the main axis,
 * `align-self` / `justify-self: stretch` written on the cross axis.
 */
function explicitFill(
  node: MeasuredNode,
  parent: MeasuredNode | undefined,
): { w: boolean; h: boolean } {
  const asked = parseSizing(node.dataAttrs[ATTR.sizing]);
  const pct = (v: string | undefined) => !!v && v.trim().endsWith('%');
  const cs = node.computedStyle;
  const ps = parent?.computedStyle;
  const flex = !!ps && /flex/.test(ps.display);
  const grid = !!ps && /grid/.test(ps.display);
  const row = flex && !(ps!.flexDirection ?? 'row').startsWith('column');
  const grows = flex && parseFloat(cs.flexGrow ?? '0') > 0;
  const stretch = cs.alignSelf === 'stretch';
  return {
    w:
      asked?.[0] === 'fill' ||
      pct(node.authored?.['width']) ||
      (row && grows) ||
      (flex && !row && stretch) ||
      (grid && cs.justifySelf === 'stretch'),
    h:
      asked?.[1] === 'fill' ||
      pct(node.authored?.['height']) ||
      (flex && !row && grows) ||
      (row && stretch) ||
      (grid && stretch),
  };
}

/** A board's layout padding as CSS sides. */
function paddingOf(s: Rec): { top: number; right: number; bottom: number; left: number } {
  const p = (s['layoutPadding'] ?? {}) as Partial<Record<'p1' | 'p2' | 'p3' | 'p4', number>>;
  return { top: p.p1 ?? 0, right: p.p2 ?? 0, bottom: p.p3 ?? 0, left: p.p4 ?? 0 };
}

/**
 * Boards this import creates that hug an axis their children fill (a copy
 * at `width:100%` in a column the browser shrink-wrapped): Penpot would
 * collapse them. As the editor does (`change-h/v-sizing?`), they keep the
 * size they were measured at, fixed; one note names them.
 */
function fixHugsAroundFills(plan: MarkupImportPlan, objects: Record<string, Rec>): void {
  const fixed: string[] = [];
  for (const c of plan.changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'add-obj') continue;
    const s = objects[c['id'] as string];
    if (!s || s['type'] !== 'frame' || s['layout'] !== 'flex') continue;
    const kids = ((s['shapes'] as string[] | undefined) ?? [])
      .map((k) => objects[k])
      .filter((k): k is Rec => !!k);
    const fix = hugAxesToFix(s as never, kids as never);
    if (!fix.h && !fix.v) continue;
    const obj = c['obj'] as Rec;
    if (fix.h) obj['layoutItemHSizing'] = 'fix';
    if (fix.v) obj['layoutItemVSizing'] = 'fix';
    const axes = [fix.h ? 'width' : '', fix.v ? 'height' : ''].filter(Boolean).join(' and ');
    fixed.push(`"${String(s['name'])}" (${axes})`);
  }
  if (!fixed.length) return;
  const one = fixed.length === 1;
  const list =
    fixed.slice(0, 5).join(', ') + (fixed.length > 5 ? `, +${fixed.length - 5} more` : '');
  plan.warnings.push(
    `${fixed.length} board${one ? '' : 's'} fixed at ${one ? 'its' : 'their'} measured size on an axis ${one ? 'it' : 'they'} hugged while ${one ? 'its' : 'their'} children fill it (Penpot collapses them; the editor fixes such a board too): ${list}`,
  );
}

/**
 * Absolute roots of a flex / grid target drawn behind in-flow siblings:
 * the browser paints a positioned element above in-flow ones, Penpot paints
 * a layout board's children by `layoutItemZIndex`, then layer order (the
 * slot `index` / `above` / `below` asked for).
 */
function zOrderNotes(
  objects: Record<string, Rec>,
  parentId: Uuid,
  positioned: ReadonlySet<string>,
  warnings: string[],
): void {
  const parent = objects[parentId];
  if (!parent || !positioned.size) return;
  const kids = ((parent['shapes'] as string[] | undefined) ?? []).filter((k) => objects[k]);
  // bottom → top: a flex row/column paints the first of `shapes` on top
  const reversed =
    parent['layout'] === 'flex' && !String(parent['layoutFlexDir'] ?? 'row').endsWith('reverse');
  const byLayer = reversed ? [...kids].reverse() : kids;
  const zOf = (id: string) => (objects[id]!['layoutItemZIndex'] as number | undefined) ?? 0;
  const paint = byLayer
    .map((id, i) => ({ id, i }))
    .sort((a, b) => zOf(a.id) - zOf(b.id) || a.i - b.i)
    .map((r) => r.id);
  for (const id of positioned) {
    if (!objects[id] || zOf(id) !== 0) continue;
    const above = paint
      .slice(paint.indexOf(id) + 1)
      .filter((k) => objects[k]!['layoutItemAbsolute'] !== true);
    if (!above.length) continue;
    const names = above
      .slice(0, 3)
      .map((k) => JSON.stringify(String(objects[k]!['name'])))
      .join(', ');
    warnings.push(
      `${JSON.stringify(String(objects[id]!['name']))}: position:absolute, drawn behind ${above.length} in-flow layer${above.length === 1 ? '' : 's'} of ${JSON.stringify(String(parent['name']))} (${names}${above.length > 3 ? ', …' : ''}) by its slot, where the browser paints it above them: z-index:1 keeps it on top (layoutItemZIndex), z-index:-1 says it belongs behind`,
    );
  }
}

/**
 * One line per root: where it sits in its parent, and its bounds relative to
 * the parent (`· at x,y w×h`; the page: page coordinates). `planMarkupImport`
 * reports them as planned; in a flex/grid board the layout pass moves them on
 * write, so call this again on the written file for the final bounds.
 */
export function describeLanded(
  file: ReplicaFile,
  pageId: Uuid,
  roots: readonly Uuid[],
  parentId?: Uuid,
): string[] {
  const objects = pageObjects(file, pageId);
  const pageRoot = rootIdOf(objects);
  return landedLines(objects, parentId ?? pageRoot, roots, pageRoot);
}

const num = (n: number) => String(Math.round(n * 100) / 100);

function landedLines(
  objects: Record<string, Rec>,
  parentId: Uuid,
  roots: readonly Uuid[],
  pageRoot: Uuid,
) {
  const parent = objects[parentId]!;
  const kids = ((parent['shapes'] as Uuid[] | undefined) ?? []).filter((k) => objects[k]);
  const name = (id: Uuid) => JSON.stringify(String(objects[id]?.['name'] ?? id));
  const where = parentId === pageRoot ? 'the page' : name(parentId);
  const origin = parentId === pageRoot ? { x: 0, y: 0 } : boxOf(parent as never);
  const bounds = (id: Uuid) => {
    const s = objects[id];
    if (!s) return '';
    const b = boxOf(s as never);
    return ` · at ${num(b.x - origin.x)},${num(b.y - origin.y)} ${num(b.width)}×${num(b.height)}`;
  };
  const place = (id: Uuid): string => {
    if (parent['layout'] && objects[id]?.['layoutItemAbsolute'] === true) {
      const kind =
        parent['layout'] === 'flex' ? `flex ${String(parent['layoutFlexDir'] ?? 'row')}` : 'grid';
      return `absolute in ${kind} ${where}`;
    }
    if (parent['layout'] === 'flex') {
      const dir = String(parent['layoutFlexDir'] ?? 'row');
      const visual = dir.endsWith('reverse') ? kids : [...kids].reverse();
      return `item ${visual.indexOf(id) + 1} of ${visual.length} of flex ${dir} ${where}`;
    }
    if (parent['layout'] === 'grid') {
      const cells = Object.values(
        (parent['layoutGridCells'] ?? {}) as Record<
          string,
          { row: number; column: number; shapes?: string[] }
        >,
      );
      const cell = cells.find((c) => (c.shapes ?? []).includes(id));
      return cell
        ? `grid ${where}, row ${cell.row} column ${cell.column}`
        : `grid ${where}, no cell`;
    }
    const k = kids.indexOf(id);
    const pos = k === kids.length - 1 ? 'on top' : `layer ${k + 1} of ${kids.length} from the back`;
    return `${pos} in ${where}`;
  };
  return roots.map((id) => `${name(id)} ${id}: ${place(id)}${bounds(id)}`);
}

/** The import plan with its slots replaced by component copies (one plan). */
async function importWithInstances(
  input: MarkupImportInput,
  changes0: Change[],
  built: Awaited<ReturnType<typeof buildShapesFromHtml>>,
  specs: InstanceSpec[],
  warnings: string[],
  parentId: Uuid,
  pageRoot: Uuid,
  decls: Declarations | null = null,
): Promise<MarkupImportPlan> {
  const { file, pageId } = input;
  let changes = changes0;
  const byKey = new Map(specs.map((s) => [s.key as string, s]));
  const slots = new Map<Uuid, InstanceSpec>();
  for (const [shapeId, node] of built.shapeToNode) {
    // the element's own shape (an svg stand-in's inner shapes map to it too)
    if (built.nodeToShape.get(node) !== shapeId) continue;
    const key = built.measured[node]?.dataAttrs[INSTANCE_ATTR];
    const spec = key ? byKey.get(key) : undefined;
    if (!spec) continue;
    slots.set(shapeId as Uuid, spec);
    authoredCopySize(spec, built.measured[node]?.authored, built.measured[node]?.computedStyle);
  }
  // A copy of a component declared here was measured as a clone of its main:
  // only its root (the slot) is kept, the copy replaces it.
  const parentOf = new Map(
    built.shapes.map((s) => [s.id as string, (s as unknown as Rec)['parentId'] as string]),
  );
  const inside = (id: Uuid, rootId: Uuid): boolean => {
    for (let cur: string | undefined = id, i = 0; cur && i < 256; i++) {
      if (cur === rootId) return true;
      const next = parentOf.get(cur);
      if (next === cur) break;
      cur = next;
    }
    return false;
  };
  const dropped = new Set<string>();
  for (const s of built.shapes)
    for (const slot of slots.keys())
      if (s.id !== slot && inside(s.id as Uuid, slot)) dropped.add(s.id);
  if (dropped.size) {
    changes = changes
      .filter((c) => !(c.type === 'add-obj' && dropped.has((c as unknown as Rec)['id'] as string)))
      .map((c) =>
        c.type === 'reg-objects'
          ? ({
              ...c,
              shapes: ((c as unknown as Rec)['shapes'] as string[]).filter((x) => !dropped.has(x)),
            } as unknown as Change)
          : c,
      );
  }
  let steps: ReturnType<typeof declarationSteps> | undefined;
  if (decls) {
    const shapeOfKey = new Map<string, Uuid>();
    for (const [node, shapeId] of built.nodeToShape) {
      const key = built.measured[node]?.dataAttrs[DECL_ATTR];
      if (key && !dropped.has(shapeId)) shapeOfKey.set(key, shapeId as Uuid);
    }
    const errors: string[] = [];
    steps = declarationSteps(
      decls,
      pageId,
      (k) => shapeOfKey.get(k),
      new Map([...slots].map(([id, s]) => [id, s.resolved.componentId])),
      inside,
      errors,
    );
    if (errors.length) throw new MarkupError(errors);
  }
  for (const s of specs)
    if (![...slots.values()].includes(s))
      warnings.push(
        `"${s.label}": its element has no box (display:none or zero size?): no copy made`,
      );
  const grid = (pageObjects(file, pageId)[parentId] as Rec | undefined)?.['layout'] === 'grid';
  const plan = await planInstanceSlots({
    file,
    pageId,
    ...(input.libraries ? { libraries: input.libraries } : {}),
    base: {
      changes,
      inverse: [],
      preconditions: capturePreconditions(
        file,
        pageId,
        [parentId],
        preconditionAttrs(false, grid, slotted(input)),
      ),
      diff: [],
      warnings,
      rootIds: built.rootIds as Uuid[],
    },
    slots,
    tokens: tokenResolver(file, undefined, warnings),
    ...(input.build?.fontCatalog ? { catalog: input.build.fontCatalog } : {}),
    ...(steps ? { steps } : {}),
  });
  if (plan.errors.length) throw new MarkupError(plan.errors);
  const { errors: _e, components, instances, ...rest } = plan;
  void _e;
  const post = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {}).post;
  return {
    ...rest,
    ...(specs.length ? { instances } : {}),
    ...(components.length ? { components } : {}),
    landed: landedLines(pageObjects(post, pageId), parentId, plan.rootIds, pageRoot),
  };
}

const MAX_UNLINKED = 6;

/**
 * One line on the token links of an import written without `tokenize`: how
 * many properties of the new layers are linked, and which literal values equal
 * a token of the file (or a library colour / typography) and are not
 * (link-matching on the planned result, nothing written). Undefined when
 * there is neither.
 */
export function tokenLinksLine(
  file: ReplicaFile,
  pageId: Uuid,
  plan: Pick<WritePlan, 'changes' | 'intents' | 'rootIds'>,
  opts: LinkMatchingOptions = {},
): string | undefined {
  if (!plan.rootIds.length) return undefined;
  let link: LinkReport;
  let bound = 0;
  try {
    const post = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {}).post;
    link = planLinkMatching(post, { pageId, shapeIds: [...plan.rootIds] }, opts).link;
    const objects = pageObjects(post, pageId);
    const count = (id: Uuid): void => {
      const s = objects[id];
      if (!s) return;
      bound += Object.keys(s.appliedTokens ?? {}).length;
      s.shapes?.forEach(count);
    };
    plan.rootIds.forEach(count);
  } catch {
    return undefined;
  }
  const unlinked = link.linked;
  const unsure = link.skipped.length
    ? `; ${link.skipped.length} more match in part or match several`
    : '';
  if (!unlinked.length) {
    return bound || unsure
      ? `tokens: ${bound} properties linked${unsure || ', no other value equals a token'}`
      : undefined;
  }
  // the same value on several layers is one thing to fix
  const by = new Map<string, Set<string>>();
  for (const l of unlinked) {
    const k = `${l.what} = ${l.to}`;
    by.set(k, (by.get(k) ?? new Set()).add(`"${l.name}"`));
  }
  const rows = [...by].map(([k, names]) => {
    const n = [...names];
    return `${k} on ${n.slice(0, 3).join(', ')}${n.length > 3 ? ` +${n.length - 3}` : ''}`;
  });
  const more = rows.length > MAX_UNLINKED ? `; +${rows.length - MAX_UNLINKED} more` : '';
  return `tokens: ${bound} properties linked; not linked though equal to a token or library style: ${rows.slice(0, MAX_UNLINKED).join('; ')}${more} (tokens {op:'link-matching', ids} links them)${unsure}`;
}
