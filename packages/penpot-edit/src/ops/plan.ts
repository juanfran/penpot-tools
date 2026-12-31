/**
 * `planEdit(file, { pageId, ops })`: a batch of edit ops on one page → one
 * {@link WritePlan}. Ops run in order on a working copy, so each sees what
 * the previous ones did (ids created by op N are reachable as `$N`).
 */
import { checkSelector, resolveSelectorRefs } from '../find/selector.ts';
import { byLastSegment, didYouMean, PageQuery, suggestShapes } from '../find/find.ts';
import { ROOT_ID } from '../apply/util.ts';
import { withComponentSync } from '../components/sync.ts';
import { ALL_NOOP, noopOpsWarning, targetsLabel, type NoopOp } from '../noop.ts';
import type { GridCellPlace } from './tree.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { transfer, type TransferPlace } from './transfer.ts';
import { finalizePlan, PlanContext, PlanError, runLabelled } from './context.ts';
import {
  centerOf,
  GeometryEdit,
  mirror,
  ownMirror,
  selectionCenter,
  translation,
} from './geometry.ts';
import { booleanOp, flattenOp, maskOp, unmaskOp } from './bool-mask.ts';
import {
  addExport,
  addFlow,
  addInteraction,
  removeExport,
  removeFlow,
  removeInteraction,
  renameFlow,
  updateInteraction,
  type InteractionInput,
} from './prototype.ts';
import { applySetProps, checkSetProps, renameShapes, setFlag } from './props.ts';
import { replaceColor, replaceText, type ReplaceScope } from './replace.ts';
import { resizeLayer } from './resize.ts';
import {
  deleteShapes,
  duplicate,
  groupShapes,
  originOf,
  reorder,
  reparent,
  ungroup,
  wrapInBoard,
} from './structure.ts';
import { cleanLoops, gridCellProblem, hasLayout, isFlex, isGrid, moveChange } from './tree.ts';
import type {
  AlignOp,
  EditOp,
  OpResult,
  PlanEditInput,
  PlanEditOptions,
  ReplaceColorOp,
  ReplaceTextOp,
  Target,
} from './types.ts';

const OP_KINDS = new Set([
  'move-to-page',
  'copy-to-page',
  'copy-to-file',
  'move',
  'align',
  'distribute',
  'resize',
  'rotate',
  'flip',
  'reparent',
  'reorder',
  'delete',
  'duplicate',
  'rename',
  'hide',
  'show',
  'lock',
  'unlock',
  'group',
  'ungroup',
  'wrap-in-board',
  'boolean',
  'mask',
  'unmask',
  'flatten',
  'add-interaction',
  'update-interaction',
  'remove-interaction',
  'add-flow',
  'rename-flow',
  'remove-flow',
  'add-export',
  'remove-export',
  'set',
  'replace-color',
  'replace-text',
  'remeasure',
]);

export interface EditPlan extends WritePlan {
  /** Per op: the shapes it targeted and the ones it created. */
  results: OpResult[];
  /**
   * `copy-to-file`: the plan writes this file (not the one planned on), and
   * `media` maps the placeholder media ids in its changes to the source
   * file's media objects, to clone into it before sending.
   */
  target?: { fileId: Uuid; pageId: Uuid; media: Record<string, string> };
  /** The page the last `move-to-page` / `copy-to-page` op put layers on. */
  landedOn?: Uuid;
}

export function planEdit(
  file: ReplicaFile,
  input: PlanEditInput,
  opts: PlanEditOptions = {},
): EditPlan {
  if (!input || !Array.isArray(input.ops))
    throw new PlanError(['ops: expected an array of edit ops']);
  if (input.ops.length === 0) throw new PlanError(['ops: nothing to do']);
  const ctx = new PlanContext(file, input.pageId, opts);
  if (input.ops.some((o) => o?.op === 'copy-to-file')) return planCopyToFile(ctx, input, opts);
  let landedOn: Uuid | undefined;
  const results: OpResult[] = [];
  const remeasure: Uuid[] = [];
  const noops: NoopOp[] = [];
  // layers later ops move to a cell, reparent or delete, by literal id
  // (refs and selectors are resolved as each op runs)
  input.ops.forEach((op, i) => {
    const o = op as { op?: unknown; ids?: unknown; cell?: unknown };
    const moves = (o?.op === 'reorder' && !!o.cell) || o?.op === 'reparent' || o?.op === 'delete';
    if (!moves) return;
    const raw = Array.isArray(o.ids) ? o.ids : [o.ids];
    for (const r of raw)
      if (typeof r === 'string' && !r.startsWith('$')) ctx.laterMoves.set(r as Uuid, i);
  });
  input.ops.forEach((op, i) => {
    ctx.opIndex = i;
    ctx.label = `op #${i} (${String((op as { op?: unknown })?.op)})`;
    runLabelled(ctx.label, () => planOne(op, i));
  });
  function planOne(op: EditOp, i: number): void {
    if (!op || typeof op !== 'object' || !OP_KINDS.has(op.op)) {
      ctx.fail(`unknown op; expected one of ${[...OP_KINDS].join(', ')}`);
    }
    if (op.op === 'replace-color' || op.op === 'replace-text') {
      planReplace(op, i);
      return;
    }
    const targets = resolveTargets(ctx, op, results);
    // measured and re-laid out by `executeWrite`, after the other ops
    if (op.op === 'remeasure')
      for (const t of targets) if (!remeasure.includes(t)) remeasure.push(t);
    const before = ctx.changes.length;
    const page =
      op.op === 'move-to-page' || op.op === 'copy-to-page'
        ? resolvePage(ctx, file, op.page)
        : undefined;
    if (page) landedOn = page;
    const created = op.op === 'remeasure' ? [] : runOp(ctx, op, targets, results, opts);
    if (op.op !== 'remeasure' && ctx.changes.length === before)
      noops.push({
        index: i,
        label: `${op.op} ${targetsLabel(targets.map((t) => ctx.describe(t)))}`.trim(),
      });
    results.push({ op: op.op, targets, created, ...(page ? { page } : {}) });
    ctx.rootIds.push(...(created.length ? created : targets.filter((t) => ctx.shape(t))));
  }
  function planReplace(op: ReplaceColorOp | ReplaceTextOp, i: number): void {
    // what earlier ops did to a main reaches its copies first: read before it, a copy
    // still has the old value, and writing that would keep it from following
    if (ctx.changes.length) ctx.emit(...withComponentSync(file, ctx.changes).added);
    const before = ctx.changes.length;
    const limited = op.ids !== undefined || op.selector !== undefined;
    const scopes = replaceScopes(ctx, op, results);
    const r =
      op.op === 'replace-color'
        ? replaceColor(scopes, op, limited)
        : replaceText(scopes, op, limited);
    if (ctx.changes.length === before)
      noops.push({
        index: i,
        label: `${op.op} ${op.op === 'replace-color' ? op.from : JSON.stringify(op.find)}`,
      });
    results.push({
      op: op.op,
      targets: r.changed,
      created: [],
      note: r.note,
      pages: r.pages,
      followed: r.followed,
    });
    ctx.rootIds.push(...r.changed);
  }
  ctx.label = '';
  const extra = {
    ...(remeasure.length
      ? { remeasure: [{ pageId: input.pageId, ids: remeasure.filter((id) => ctx.shape(id)) }] }
      : {}),
    ...(ctx.layoutStarts.size
      ? { layoutStarts: { pageId: input.pageId, ids: [...ctx.layoutStarts] } }
      : {}),
  };
  if (ctx.changes.length === 0) {
    // a remeasure writes only once executed: the other ops are still named
    const noop = remeasure.length ? noopOpsWarning(noops, input.ops.length) : ALL_NOOP;
    return {
      changes: [],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: noop ? [...ctx.warnings, noop] : [...ctx.warnings],
      rootIds: [...new Set(ctx.rootIds)],
      results,
      ...extra,
    };
  }
  if (noops.length) ctx.warnings.push(noopOpsWarning(noops, input.ops.length));
  // A batch is one decision: all of it or nothing (`atomic: false` opts out).
  const atomic = input.atomic ?? true;
  const plan = finalizePlan(file, ctx.changes, ctx.warnings, ctx.rootIds, { atomic });
  return { ...plan, results, ...extra, ...(landedOn ? { landedOn } : {}) };
}

/** A page of `file` by id or exact name. */
export function resolvePage(ctx: PlanContext, file: ReplicaFile, ref: unknown): Uuid {
  if (typeof ref !== 'string' || !ref.trim()) ctx.fail('page: expected a page id or name');
  const r = ref.trim();
  if (file.data.pagesIndex[r as Uuid]) return r as Uuid;
  const named = file.data.pages.filter(
    (p) => String(file.data.pagesIndex[p as Uuid]?.name ?? '') === r,
  );
  if (named.length === 1) return named[0] as Uuid;
  const list = file.data.pages
    .map((p) => `"${String(file.data.pagesIndex[p as Uuid]?.name)}" ${p}`)
    .join(', ');
  return ctx.fail(
    named.length
      ? `page "${r}": ${named.length} pages have that name; pass its id (${named.join(', ')})`
      : `page "${r}" not found in file "${file.name}" (pages: ${list}; pages {op:"create"} adds one)`,
  );
}

function transferPlace(
  ctx: PlanContext,
  op: Extract<EditOp, { op: 'move-to-page' | 'copy-to-page' | 'copy-to-file' }>,
  results: OpResult[],
): TransferPlace {
  return {
    ...placement(ctx, op, results),
    ...(op.parent !== undefined && op.parent !== 'root' ? { parent: op.parent as Uuid } : {}),
    ...(op.x !== undefined ? { x: num(ctx, op.x, 'x') } : {}),
    ...(op.y !== undefined ? { y: num(ctx, op.y, 'y') } : {}),
  };
}

/**
 * `copy-to-file` (alone in its call): the layers, read on `ctx`'s page,
 * copied into `opts.copyTarget`; the plan is a write of that file.
 */
function planCopyToFile(ctx: PlanContext, input: PlanEditInput, opts: PlanEditOptions): EditPlan {
  const op = input.ops[0] as Extract<EditOp, { op: 'copy-to-file' }>;
  ctx.label = `op #0 (copy-to-file)`;
  return runLabelled(ctx.label, () => {
    if (input.ops.length > 1 || op.op !== 'copy-to-file')
      ctx.fail(
        'copy-to-file goes alone in its call (it writes another file); send the other ops in their own edit call',
      );
    const target = opts.copyTarget?.file;
    if (!target || target.id !== op.file)
      ctx.fail(`internal: the target file ${String(op.file)} was not given to the planner`);
    if (target.id === ctx.original.id)
      ctx.fail('that is this file: use copy-to-page (or duplicate) within a file');
    const results: OpResult[] = [];
    const ids = resolveTargets(ctx, op, results);
    const pageId =
      op.page !== undefined ? resolvePage(ctx, target, op.page) : (target.data.pages[0] as Uuid);
    const dst = new PlanContext(target, pageId, opts);
    dst.label = ctx.label;
    const out = transfer(ctx, dst, ids, 'copy', transferPlace(ctx, op, results), {
      source: ctx.original,
      libraries: new Set([target.id, ...opts.copyTarget!.libraries]),
      ...(opts.copyTarget!.fontCatalog ? { fontCatalog: opts.copyTarget!.fontCatalog } : {}),
    });
    const plan = finalizePlan(target, dst.changes, [...ctx.warnings, ...dst.warnings], out.roots, {
      atomic: input.atomic ?? true,
    });
    return {
      ...plan,
      results: [{ op: 'copy-to-file', targets: ids, created: out.roots, page: pageId }],
      target: { fileId: target.id, pageId, media: out.media },
    };
  });
}

function resolveRef(ctx: PlanContext, ref: string, results: OpResult[]): Uuid[] {
  const m = /^\$(\d+)(?:\.(\d+))?$/.exec(ref);
  if (!m) return [ref as Uuid];
  const n = Number(m[1]);
  const r = results[n];
  if (!r) ctx.fail(`${ref}: op #${n} has not run yet (references point to earlier ops)`);
  const list = r.created.length ? r.created : r.targets;
  if (m[2] === undefined) return list;
  const k = Number(m[2]);
  if (!list[k]) ctx.fail(`${ref}: op #${n} produced only ${list.length} shape(s)`);
  return [list[k]!];
}

function resolveOne(ctx: PlanContext, ref: string, results: OpResult[]): Uuid {
  const list = resolveRef(ctx, ref, results);
  if (list.length !== 1) ctx.fail(`${ref} names ${list.length} shapes, expected one`);
  return list[0]!;
}

function resolveTargets(
  ctx: PlanContext,
  op: Target & { op: string },
  results: OpResult[],
): Uuid[] {
  const hasIds = op.ids !== undefined;
  const hasSel = op.selector !== undefined;
  if (hasIds === hasSel) ctx.fail('give exactly one of ids or selector');
  if (hasIds) {
    const raw = Array.isArray(op.ids) ? op.ids : [op.ids!];
    if (raw.length === 0) ctx.fail('ids is empty');
    const out: Uuid[] = [];
    for (const r of raw) {
      if (typeof r !== 'string') ctx.fail(`ids: expected shape ids, got ${JSON.stringify(r)}`);
      for (const id of resolveRef(ctx, r, results)) {
        ctx.need(id);
        if (!out.includes(id)) out.push(id);
      }
    }
    return out;
  }
  const errors = checkSelector(op.selector, 'selector');
  if (errors.length) ctx.fail(errors.join('; '));
  const selector = resolveSelectorRefs(op.selector!, (r) => resolveRef(ctx, r, results));
  let ids = new PageQuery(ctx.work, ctx.pageId).select(selector);
  // a delete takes no near name: repeated, it would remove another layer
  const alt =
    ids.length || op.op === 'delete' ? undefined : byLastSegment(ctx.work, selector, [ctx.pageId]);
  if (alt) {
    ids = new PageQuery(ctx.work, ctx.pageId).select(alt.selector);
    if (ids.length) for (const note of alt.notes) ctx.warn(note);
  }
  if (ids.length === 0) {
    const hint = didYouMean(suggestShapes(ctx.work, selector, ctx.pageId));
    ctx.fail(
      `selector ${JSON.stringify(op.selector)} matched no shape on page "${ctx.pageName()}"${hint ? `; ${hint}` : ''}`,
    );
  }
  return ids;
}

/** The pages (and subtrees) a replace looks in. */
function replaceScopes(
  ctx: PlanContext,
  op: ReplaceColorOp | ReplaceTextOp,
  results: OpResult[],
): ReplaceScope[] {
  if (op.ids === undefined && op.selector === undefined)
    return (op.allPages ? ctx.original.data.pages : [ctx.pageId]).map((p) => ({
      ctx: ctx.forPage(p),
    }));
  if (!op.allPages) return [{ ctx, roots: resolveTargets(ctx, op, results) }];
  if (op.ids !== undefined)
    ctx.fail('give ids (layers of this page) or allPages: true, not both; a selector goes with it');
  const errors = checkSelector(op.selector, 'selector');
  if (errors.length) ctx.fail(errors.join('; '));
  const selector = resolveSelectorRefs(op.selector!, (r) => resolveRef(ctx, r, results));
  // `limit` counts over the file, as in `find`
  let left = selector.limit ?? Infinity;
  const scopes = ctx.original.data.pages
    .map((p) => {
      const roots = new PageQuery(ctx.work, p).select(selector).slice(0, left);
      left -= roots.length;
      return { ctx: ctx.forPage(p), roots };
    })
    .filter((s) => s.roots.length);
  if (!scopes.length) {
    const hint = didYouMean(suggestShapes(ctx.work, selector));
    ctx.fail(
      `selector ${JSON.stringify(op.selector)} matched no shape on any page${hint ? `; ${hint}` : ''}`,
    );
  }
  return scopes;
}

function num(ctx: PlanContext, v: unknown, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) ctx.fail(`${what}: expected a number`);
  return v;
}

function runOp(
  ctx: PlanContext,
  op: EditOp,
  ids: Uuid[],
  results: OpResult[],
  opts: PlanEditOptions,
): Uuid[] {
  const setOpts = opts.fontCatalog ? { catalog: opts.fontCatalog } : {};
  switch (op.op) {
    case 'move-to-page':
    case 'copy-to-page': {
      const dst = ctx.forPage(resolvePage(ctx, ctx.original, op.page));
      const mode = op.op === 'move-to-page' ? 'move' : 'copy';
      return transfer(ctx, dst, ids, mode, transferPlace(ctx, op, results)).roots;
    }
    case 'copy-to-file':
      return ctx.fail('copy-to-file goes alone in its call (it writes another file)');
    case 'move':
      moveOp(ctx, ids, op);
      return [];
    case 'align':
      alignOp(ctx, ids, op.to);
      return [];
    case 'distribute':
      distributeOp(ctx, ids, op.axis);
      return [];
    case 'resize': {
      const width = num(ctx, op.width, 'width');
      const height = num(ctx, op.height, 'height');
      if (width === undefined && height === undefined) ctx.fail('give width and/or height');
      if ((width !== undefined && width <= 0) || (height !== undefined && height <= 0))
        ctx.fail('width/height must be > 0');
      for (const id of ids) resizeLayer(ctx, id, { ...op, width, height });
      return [];
    }
    case 'rotate': {
      const by = num(ctx, op.by, 'by');
      const to = num(ctx, op.to, 'to');
      if ((by === undefined) === (to === undefined)) ctx.fail('give exactly one of by or to');
      const geo = new GeometryEdit(ctx);
      for (const id of cleanLoops(ctx, ids)) {
        const s = ctx.need(id);
        const delta = by ?? to! - Number(s.rotation ?? 0);
        if (delta === 0) continue;
        geo.rotateTree(id, delta, centerOf(s));
      }
      geo.commit();
      return [];
    }
    case 'flip': {
      const axis = op.axis;
      if (axis !== 'horizontal' && axis !== 'vertical')
        ctx.fail(
          "axis: expected 'horizontal' (mirror left↔right, flipX) or 'vertical' (top↔bottom, flipY)",
        );
      // Penpot leaves variant sets out of a flip (their variants can be flipped)
      const list = cleanLoops(ctx, ids).filter((id) => {
        if (ctx.need(id)['isVariantContainer'] !== true) return true;
        ctx.warn(
          `${ctx.describe(id)} is a variant set: not flipped (as Penpot); flip its variants instead`,
        );
        return false;
      });
      if (!list.length) return [];
      const m = mirror(axis, selectionCenter(list.map((id) => ctx.need(id))));
      const geo = new GeometryEdit(ctx);
      for (const id of list) geo.transformTree(id, m);
      geo.commit();
      return [];
    }
    case 'reparent': {
      const parent = op.parent === 'root' ? ROOT_ID : resolveOne(ctx, op.parent, results);
      reparent(ctx, ids, parent, placement(ctx, op, results), {
        x: num(ctx, op.x, 'x'),
        y: num(ctx, op.y, 'y'),
      });
      return [];
    }
    case 'reorder':
      if (
        op.to === undefined &&
        op.index === undefined &&
        op.above === undefined &&
        op.below === undefined &&
        op.cell === undefined
      ) {
        ctx.fail('give to (front/back/forward/backward), index, above, below or cell (grid)');
      }
      reorder(ctx, ids, op.to, placement(ctx, op, results));
      return [];
    case 'delete':
      deleteShapes(ctx, ids, op.force === true);
      return [];
    case 'duplicate': {
      const place = placement(ctx, op, results);
      return duplicate(ctx, ids, {
        ...offsets(ctx, op),
        relativeTo: op.relativeTo,
        ...(Object.keys(place).length ? { place } : {}),
        inPlace: op.inPlace,
        count: op.count,
        name: op.name,
      });
    }
    case 'rename':
      renameShapes(ctx, ids, op.name, op.selector !== undefined);
      return [];
    case 'hide':
    case 'show':
    case 'lock':
    case 'unlock':
      setFlag(ctx, ids, op.op);
      return [];
    case 'group':
      return [groupShapes(ctx, ids, op.name)];
    case 'ungroup':
      ungroup(ctx, ids);
      return [];
    case 'wrap-in-board': {
      const props = op.props ? checkSetProps(ctx, op.props) : undefined;
      return [
        wrapInBoard(
          ctx,
          ids,
          { name: op.name, layout: op.layout, props: props as never },
          (id, p) => applySetProps(ctx, id, checkSetProps(ctx, p), setOpts),
        ),
      ];
    }
    case 'boolean':
      return [booleanOp(ctx, ids, op.type, op.name)];
    case 'mask':
      return [maskOp(ctx, ids, op.name)];
    case 'unmask':
      unmaskOp(ctx, ids);
      return [];
    case 'flatten':
      flattenOp(ctx, ids);
      return [];
    case 'add-interaction':
    case 'update-interaction': {
      const { op: kind, ids: _i, selector: _s, ...rest } = op as unknown as Record<string, unknown>;
      const resolve = (ref: string) => resolveOne(ctx, ref, results);
      if (kind === 'add-interaction') addInteraction(ctx, ids, rest as InteractionInput, resolve);
      else {
        const { index, ...fields } = rest;
        if (index === undefined) ctx.fail('index: which interaction (0 = first)');
        updateInteraction(ctx, ids, index as number, fields as InteractionInput, resolve);
      }
      return [];
    }
    case 'remove-interaction':
      removeInteraction(ctx, ids, {
        ...(op.index !== undefined ? { index: op.index } : {}),
        ...(op.destination !== undefined
          ? { destination: resolveOne(ctx, op.destination, results) }
          : {}),
      });
      return [];
    case 'add-flow':
      addFlow(ctx, ids, op.name);
      return [];
    case 'rename-flow':
      renameFlow(ctx, ids, op.name);
      return [];
    case 'remove-flow':
      removeFlow(ctx, ids);
      return [];
    case 'add-export': {
      const { op: _o, ids: _i, selector: _s, ...e } = op;
      addExport(ctx, ids, e);
      return [];
    }
    case 'remove-export':
      removeExport(ctx, ids, op.index);
      return [];
    case 'set': {
      const props = checkSetProps(ctx, op.props);
      // a name: sets first, so their variants already carry it (no rename of their own)
      if ('name' in props)
        ids = [
          ...ids.filter((id) => ctx.shape(id)?.['isVariantContainer'] === true),
          ...ids.filter((id) => ctx.shape(id)?.['isVariantContainer'] !== true),
        ];
      for (const id of ids) {
        setFlips(ctx, id, props);
        applySetProps(ctx, id, props, setOpts);
      }
      return [];
    }
    case 'replace-color':
    case 'replace-text':
      return ctx.fail('internal: planned by planReplace');
    case 'remeasure':
      return [];
  }
}

/**
 * `set` `flipX` / `flipY`: the flag is geometry (the transform matrix and
 * every descendant), so a layer whose flag differs is mirrored across its
 * own centre on its own axis; one that already has it is left alone.
 */
function setFlips(ctx: PlanContext, id: Uuid, props: Record<string, unknown>): void {
  for (const [key, axis] of [
    ['flipX', 'x'],
    ['flipY', 'y'],
  ] as const) {
    if (!(key in props)) continue;
    const s = ctx.need(id);
    if (s['isVariantContainer'] === true) {
      ctx.warn(`${key} not set on ${ctx.describe(id)}: a variant set is not flipped (as Penpot)`);
      continue;
    }
    if (!!s[key] === props[key]) continue;
    const geo = new GeometryEdit(ctx);
    geo.transformTree(id, ownMirror(s, axis));
    geo.commit();
  }
}

function placement(
  ctx: PlanContext,
  op: { index?: number; above?: string; below?: string; cell?: GridCellPlace },
  results: OpResult[],
) {
  const n = [op.index, op.above, op.below].filter((x) => x !== undefined).length;
  if (n > 1) ctx.fail('give only one of index, above, below');
  if (op.cell !== undefined) {
    // strict, as write_markup import: 0, negatives, NaN, 1.5, span 0 are refused, not coerced
    const problem = gridCellProblem(op.cell);
    if (problem) ctx.fail(problem);
  }
  return {
    ...(op.cell !== undefined ? { cell: op.cell } : {}),
    ...(op.index !== undefined ? { index: num(ctx, op.index, 'index') } : {}),
    ...(op.above !== undefined ? { above: resolveOne(ctx, op.above, results) } : {}),
    ...(op.below !== undefined ? { below: resolveOne(ctx, op.below, results) } : {}),
  };
}

/** `dx` / `dy` or `x` / `y`, one per axis at most. */
function offsets(ctx: PlanContext, op: { dx?: number; dy?: number; x?: number; y?: number }) {
  const dx = num(ctx, op.dx, 'dx');
  const dy = num(ctx, op.dy, 'dy');
  const x = num(ctx, op.x, 'x');
  const y = num(ctx, op.y, 'y');
  if ((dx !== undefined && x !== undefined) || (dy !== undefined && y !== undefined)) {
    ctx.fail('give either dx or x (and either dy or y), not both');
  }
  return { dx, dy, x, y };
}

function moveOp(ctx: PlanContext, ids: Uuid[], op: Extract<EditOp, { op: 'move' }>): void {
  const { dx: dx0, dy: dy0, x, y } = offsets(ctx, op);
  if (dx0 === undefined && dy0 === undefined && x === undefined && y === undefined)
    ctx.fail('give dx/dy or x/y');
  const geo = new GeometryEdit(ctx);
  for (const id of cleanLoops(ctx, ids)) {
    const s = ctx.need(id);
    const sr = s.selrect as unknown as { x: number; y: number };
    const origin = originOf(ctx, s, op.relativeTo);
    const dx = dx0 ?? (x !== undefined ? origin.x + x - sr.x : 0);
    const dy = dy0 ?? (y !== undefined ? origin.y + y - sr.y : 0);
    if (dx === 0 && dy === 0) continue;
    const parent = ctx.parentOf(id);
    if (parent && (isFlex(parent) || isGrid(parent)) && s['layoutItemAbsolute'] !== true) {
      if (isGrid(parent)) {
        ctx.warn(
          `${ctx.describe(id)} sits in grid ${ctx.describe(parent.id as Uuid)}: its position comes from its cell; not moved (set layoutItemAbsolute: true to place it freely)`,
        );
        continue;
      }
      flexReorder(ctx, id, dx, dy);
      continue;
    }
    geo.transformTree(id, translation(dx, dy));
  }
  geo.commit();
}

type Box = { x: number; y: number; width: number; height: number };

/** The rectangle wrapping a shape's points (Penpot `shapes->rect`: rotation included). */
function wrapOf(s: { points?: unknown }): Box {
  const pts = (s.points as Array<{ x: number; y: number }> | undefined) ?? [];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function unionOf(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.width));
  const y2 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: x2 - x, height: y2 - y };
}

/** Penpot `calc-align-pos`: where `w` goes to align with `r` on `to`. */
function alignDelta(w: Box, r: Box, to: AlignTo): { dx: number; dy: number } {
  switch (to) {
    case 'left':
      return { dx: r.x - w.x, dy: 0 };
    case 'hcenter':
      return { dx: r.x + r.width / 2 - w.width / 2 - w.x, dy: 0 };
    case 'right':
      return { dx: r.x + r.width - w.width - w.x, dy: 0 };
    case 'top':
      return { dx: 0, dy: r.y - w.y };
    case 'vcenter':
      return { dx: 0, dy: r.y + r.height / 2 - w.height / 2 - w.y };
    case 'bottom':
      return { dx: 0, dy: r.y + r.height - w.height - w.y };
  }
}
type AlignTo = AlignOp['to'];
const ALIGN_TO: readonly AlignTo[] = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'];

/**
 * Layers a flex / grid layout places (not absolute): Penpot moves them and
 * its layout puts them back, so align / distribute leave them, warned.
 */
function laidOut(ctx: PlanContext, ids: readonly Uuid[], what: string): Set<Uuid> {
  const out = new Set(
    ids.filter((id) => hasLayout(ctx.parentOf(id)) && ctx.need(id)['layoutItemAbsolute'] !== true),
  );
  if (out.size)
    ctx.warn(
      `${what}: ${[...out].map((id) => ctx.describe(id)).join(', ')} ${out.size === 1 ? 'is' : 'are'} placed by a flex / grid layout and stay${out.size === 1 ? 's' : ''} where it puts ${out.size === 1 ? 'it' : 'them'} (Penpot lays the board out again after aligning): its align-items / justify-content / align-self (edit set) or layoutItemAbsolute: true place ${out.size === 1 ? 'it' : 'them'}`,
    );
  return out;
}

/**
 * Penpot's align (`align-objects`): two or more layers align to the
 * rectangle wrapping them all; one layer aligns to its parent (in the
 * parent's own axes when it is rotated). Groups move with their children.
 */
function alignOp(ctx: PlanContext, ids: Uuid[], to: AlignTo): void {
  if (!ALIGN_TO.includes(to)) ctx.fail(`to: expected one of ${ALIGN_TO.join(', ')}`);
  const list = cleanLoops(ctx, ids);
  const skip = laidOut(ctx, list, 'align');
  const geo = new GeometryEdit(ctx);
  if (list.length === 1) {
    const id = list[0]!;
    const s = ctx.need(id);
    const parent = ctx.parentOf(id);
    if (!parent || parent.id === ROOT_ID)
      ctx.fail(
        `${ctx.describe(id)} is on the page, not in a board or group: one layer aligns to its parent (as in Penpot); give two or more layers to align them to each other`,
      );
    if (skip.has(id)) return;
    // in the parent's own axes (Penpot `align-to-parent`)
    const t = parent.transform as { a: number; b: number; c: number; d: number } | undefined;
    const sr = parent.selrect as unknown as Box;
    const c = { x: sr.x + sr.width / 2, y: sr.y + sr.height / 2 };
    const inv = parent.transformInverse as
      | { a: number; b: number; c: number; d: number }
      | undefined;
    const local = (p: { x: number; y: number }) =>
      inv
        ? {
            x: c.x + inv.a * (p.x - c.x) + inv.c * (p.y - c.y),
            y: c.y + inv.b * (p.x - c.x) + inv.d * (p.y - c.y),
          }
        : p;
    const pts = ((s.points as Array<{ x: number; y: number }> | undefined) ?? []).map(local);
    const d = alignDelta(wrapOf({ points: pts }), sr, to);
    const dx = t ? t.a * d.dx + t.c * d.dy : d.dx;
    const dy = t ? t.b * d.dx + t.d * d.dy : d.dy;
    if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) geo.transformTree(id, translation(dx, dy));
    geo.commit();
    return;
  }
  const rect = unionOf(list.map((id) => wrapOf(ctx.need(id))));
  for (const id of list) {
    if (skip.has(id)) continue;
    const { dx, dy } = alignDelta(wrapOf(ctx.need(id)), rect, to);
    if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) geo.transformTree(id, translation(dx, dy));
  }
  geo.commit();
}

/**
 * Penpot's distribute (`distribute-space`): three or more layers, sorted by
 * their centre on the axis, get equal space between their wrapping
 * rectangles inside the rectangle wrapping them all (the first and last stay).
 */
function distributeOp(ctx: PlanContext, ids: Uuid[], axis: 'horizontal' | 'vertical'): void {
  if (axis !== 'horizontal' && axis !== 'vertical')
    ctx.fail('axis: expected "horizontal" or "vertical"');
  const list = cleanLoops(ctx, ids);
  if (list.length < 3)
    ctx.fail(`distribute needs at least 3 layers (got ${list.length}), as in Penpot`);
  const skip = laidOut(ctx, list, 'distribute');
  const h = axis === 'horizontal';
  const boxes = list.map((id) => ({ id, box: wrapOf(ctx.need(id)), c: centerOf(ctx.need(id)) }));
  const wrapper = unionOf(boxes.map((b) => b.box));
  boxes.sort((a, b) => (h ? a.c.x - b.c.x : a.c.y - b.c.y));
  const size = (b: Box) => (h ? b.width : b.height);
  const space = (h ? wrapper.width : wrapper.height) - boxes.reduce((n, b) => n + size(b.box), 0);
  const unit = space / (boxes.length - 1);
  if (unit < 0)
    ctx.warn(
      `distribute: the layers overlap along the ${axis} axis: they are spread with ${Math.round(-unit * 100) / 100}px of overlap each, as in Penpot`,
    );
  const geo = new GeometryEdit(ctx);
  let pos = h ? wrapper.x : wrapper.y;
  for (const b of boxes) {
    const delta = pos - (h ? b.box.x : b.box.y);
    pos += size(b.box) + unit;
    if (skip.has(b.id) || Math.abs(delta) < 1e-9) continue;
    geo.transformTree(b.id, h ? translation(delta, 0) : translation(0, delta));
  }
  geo.commit();
}

/** A move inside a flex board is a change of flow order: find where the moved centre falls. */
function flexReorder(ctx: PlanContext, id: Uuid, dx: number, dy: number): void {
  const parent = ctx.parentOf(id)!;
  const pid = parent.id as Uuid;
  const dir = String(parent['layoutFlexDir'] ?? 'row');
  const axis = dir.startsWith('column') ? 'y' : 'x';
  const reverse = dir.endsWith('reverse');
  const list = ctx.children(pid);
  // visual (flow) order: Penpot lays out children from the end of `shapes` unless reversed
  const flow = (reverse ? [...list] : [...list].reverse()).filter(
    (k) => k === id || ctx.shape(k)?.['layoutItemAbsolute'] !== true,
  );
  const c = centerOf(ctx.need(id));
  const moved = axis === 'x' ? c.x + dx : c.y + dy;
  const others = flow.filter((k) => k !== id);
  let pos = others.findIndex((k) => {
    const oc = centerOf(ctx.need(k));
    return (axis === 'x' ? oc.x : oc.y) > moved;
  });
  if (pos < 0) pos = others.length;
  const newFlow = [...others.slice(0, pos), id, ...others.slice(pos)];
  const before = flow.indexOf(id);
  if (newFlow.indexOf(id) === before) {
    ctx.warn(
      `${ctx.describe(id)} is a flex item of ${ctx.describe(pid)}: the layout sets its position; the move does not change its place in the flow, so nothing was done (set layoutItemAbsolute: true to place it freely)`,
    );
    return;
  }
  // back to `shapes` order and the final index of `id` there
  const newShapes = reverse ? newFlow : [...newFlow].reverse();
  const at = newShapes.indexOf(id);
  const rest = list.filter((k) => k !== id);
  // anchor on the in-flow neighbour (absolute children keep their own slots)
  const target = at > 0 ? rest.indexOf(newShapes[at - 1]!) + 1 : rest.indexOf(newShapes[1]!);
  ctx.emit(moveChange(ctx, pid, [id], target));
  ctx.warn(
    `${ctx.describe(id)} is a flex item of ${ctx.describe(pid)}: the move became a reorder (now at index ${newFlow.indexOf(id)} of ${newFlow.length} in visual order, 0 = first); the layout sets its exact position`,
  );
}
