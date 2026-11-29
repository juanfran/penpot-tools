/**
 * `planMarkupImport`: plain web HTML → new layers (no ids, no diff). Wraps
 * html-to-penpot's builder (Chromium lays the page out, boxes are copied).
 *
 * - On the page: one root (the top element, or a synthetic board holding
 *   several), on top, in a free spot right of the existing content unless
 *   `position`.
 * - Into a board (`parentId`): every top-level element is its own child of
 *   the board, in document order. A flex board takes them as its last items
 *   (CSS append), a grid board in its next free cells (reading order), any
 *   other board on top.
 * - `index` / `above` / `below`: `edit`'s placement (penpot-edit
 *   `placementIndex`): visual order in a flex board, layer order elsewhere.
 */
import {
  buildShapesFromHtml,
  regObjectsChange,
  shapesToAddChanges,
  type BuildContext,
  type TokenCatalog,
} from '@penpot-tools/html-to-penpot';
import { tokenToCssVarName } from '@penpot-tools/converter/tokens';
import {
  appliableAttrs,
  assignGridCell,
  capturePreconditions,
  PlanContext,
  placementIndex,
  diffOf,
  isTokenType,
  resolveTokens,
  simulate,
  tokensInScope,
  TOKEN_TYPE_INFO,
  type Change,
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
import { isMetadataElement, parseHtml, serializeNodes, type MElement } from './html.ts';
import {
  extractInstances,
  fillAxes,
  INSTANCE_ATTR,
  planInstanceSlots,
  type InstanceReport,
  type InstanceSpec,
} from './instances.ts';
import { MarkupError, tokenResolver } from './patch.ts';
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
  /** Penpot instance: measure with its fonts, size texts with penpot-text. */
  penpot?: { baseUrl: string; token?: string };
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
    tokens.push({
      name: t.name,
      type: t.type,
      attrs: isTokenType(t.type) ? TOKEN_TYPE_INFO[t.type].all : [],
      ...(value !== null ? { value } : {}),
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
    if (css !== null) decls.push(`  --${tokenToCssVarName(t.name)}: ${css};`);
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
  const warnings: string[] = [];
  let markup = input.markup;
  let specs: InstanceSpec[] = [];
  /** Only instances at the top level: each is a root (a lone copy is not wrapped). */
  let onlySlots = false;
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
    const tops = parsed.nodes.filter(
      (n): n is MElement => n.type === 'element' && !isMetadataElement(n),
    );
    onlySlots = tops.length > 0 && tops.every((n) => n.attrs.has(INSTANCE_ATTR));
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
    // Into a board every top-level element is its own child of it.
    ...(intoBoard || onlySlots ? { wrap: 'never' as const } : {}),
    ...(input.penpot
      ? {
          penpotBaseUrl: input.penpot.baseUrl,
          ...(input.penpot.token ? { penpotToken: input.penpot.token } : {}),
        }
      : {}),
    ...(input.name ? { rootName: input.name } : {}),
    ...(position ? { rootPosition: position } : {}),
    // A board without layout has no flow: positioned elements keep their CSS
    // coordinates in it (`left/top/right/bottom` against the board).
    ...(intoBoard && !flex && !grid && !input.position
      ? { cssParent: boxOf(parent as never) }
      : {}),
  };
  const built = await buildShapesFromHtml(markup, buildCtx);
  const changes = [
    ...shapesToAddChanges(built.shapes, pageId, { rootIds: built.rootIds }),
    regObjectsChange(pageId, [...built.rootIds, ...built.groupIds]),
  ] as unknown as Change[];
  const rootIds = (built.rootIds ?? [built.rootShapeId]) as Uuid[];
  const rootSet = new Set<string>(rootIds);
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
      const node = built.measured[built.shapeToNode.get(c['id'] as Uuid) ?? -1];
      if (!node || node.dataAttrs[INSTANCE_ATTR] !== undefined) continue;
      const fill = fillAxes(parseStyle(node.inlineStyle ?? ''), into);
      const obj = c['obj'] as Rec;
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
  const placeRoots = given > 0 || flex || grid;
  let slot = at;
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'add-obj' || !rootSet.has(c['id'] as string) || !placeRoots) continue;
    c['index'] = slot;
    if (!flex || reverse) slot++;
  }
  warnings.push(...built.warnings);
  if (input.name && rootIds.length > 1)
    warnings.push(
      `name "${input.name}" was not used: ${rootIds.length} top-level elements were imported, each named by its data-name`,
    );
  let all = changes;
  if (grid) {
    // Next free auto cell per root, in document order (as `edit` reparents).
    ctx.emit(...changes);
    for (const c of changes as unknown as Array<Record<string, unknown>>)
      if (c['type'] === 'add-obj' && rootSet.has(c['id'] as string))
        assignGridCell(ctx, parentId, c['id'] as Uuid);
    warnings.push(...ctx.warnings);
    all = ctx.changes;
  }
  if (specs.length || decls)
    return importWithInstances(input, all, built, specs, warnings, parentId, rootId, decls);
  const sim = simulate(file, all);
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  return {
    changes: all,
    inverse: sim.inverse,
    preconditions: capturePreconditions(
      file,
      pageId,
      [parentId],
      grid ? ['shapes', 'layoutGridCells'] : ['shapes'],
    ),
    diff: diffOf(file, sim.post, all),
    warnings,
    rootIds,
    landed: landedLines(pageObjects(sim.post, pageId), parentId, rootIds, rootId),
  };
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
    if (spec) slots.set(shapeId as Uuid, spec);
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
        grid ? ['shapes', 'layoutGridCells'] : ['shapes'],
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
