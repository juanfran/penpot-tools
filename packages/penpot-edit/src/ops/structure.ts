/**
 * Ops that change the layer tree: reparent, reorder, delete, duplicate,
 * group, ungroup, wrap-in-board. Spec (read, re-implemented):
 *   - reparent  → `generate-relocate` (common/logic/shapes.cljc)
 *   - reorder   → `vertical-order-selected` (data/workspace.cljs)
 *   - delete    → `generate-delete-shapes` (common/logic/shapes.cljc)
 *   - duplicate → `generate-duplicate-changes` / `generate-duplicate-shape-change`
 *                 (common/logic/libraries.cljc), `calc-duplicate-delta`
 *                 (data/workspace/selection.cljs)
 *   - group / ungroup → `prepare-create-group`, `remove-group-changes`,
 *                 `remove-frame-changes` (data/workspace/groups.cljs)
 *   - wrap-in-board → `prepare-create-artboard-from-selection`
 *                 (common/files/shapes_helpers.cljc)
 */
import type { Change } from '@penpot-tools/penpot-model';
import { groupGeometry, moveShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { inComponentCopy, ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { getComponent, normalizePathName, splitGroupName } from '../components/model.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { GeometryEdit, translation } from './geometry.ts';
import { applyDeleteCleanup, duplicatePageEntries } from './prototype.ts';
import {
  assignGridCell,
  cellOf,
  childHeads,
  cleanLoops,
  defaultConstraints,
  emptyGroupsAfter,
  fixFlexSizing,
  flowsReversed,
  freeGridCells,
  hasCopyAncestor,
  hasLayout,
  inAnyComponent,
  inCopyNotHead,
  insertInGrid,
  instanceRoot,
  isGrid,
  replaceInGrid,
  isGroupLike,
  layoutItemCleanup,
  moveChange,
  placementIndex,
  regObjects,
  sortByZ,
} from './tree.ts';
import type { Placement, SetProps } from './types.ts';
import { calculateFlexParams, type ParamShape } from '../layout/params.ts';

type Rec = Record<string, unknown>;

export function refuseCopyStructure(ctx: PlanContext, id: Uuid, what: string): void {
  const s = ctx.need(id);
  if (inCopyNotHead(s) || hasCopyAncestor(ctx, id)) {
    ctx.fail(
      `${ctx.describe(id)} is inside a component copy: ${what} would change the copy's structure (detach it or edit the main component)`,
    );
  }
}

/**
 * Variant sets are edited with the `components` tool. A variant set
 * container itself is a plain board for moving/reordering (the editor allows
 * it), so callers pass `allowContainer` where that holds.
 */
export function refuseVariant(
  ctx: PlanContext,
  id: Uuid,
  what: string,
  opts: { allowContainer?: boolean } = {},
): void {
  const s = ctx.need(id);
  const container = s['isVariantContainer'] === true;
  const main = !!s['variantId'] && s.mainInstance === true;
  if (!container && !main) return;
  if (container && opts.allowContainer) return;
  const cid = String(s.componentId ?? '');
  const hint = container
    ? `use the \`components\` tool on its variants (e.g. {op:"rename-variant-set"}, {op:"add-variant"}); move, reorder or duplicate the set with \`edit\` {op:"reparent"|"reorder"|"move"|"duplicate"} on the container`
    : `use the \`components\` tool: {op:"delete", component:"${cid}"} removes this variant, {op:"add-variant", component:"${cid}"} adds one; reorder it inside its set with \`edit\` {op:"reorder"}, or move the whole set by its container ${String(s.parentId)}`;
  ctx.fail(
    `${ctx.describe(id)} is ${container ? 'a variant set' : 'a variant of a set'}: ${what} it is not an \`edit\` operation; ${hint}`,
  );
}

/** Penpot: a main (or anything holding one) cannot be nested in a component. */
function refuseMainIntoComponent(ctx: PlanContext, id: Uuid, parentId: Uuid): void {
  if (parentId === ROOT_ID) return;
  const holdsMain = [id, ...ctx.descendants(id)].some((x) => ctx.shape(x)?.mainInstance === true);
  if (holdsMain && inAnyComponent(ctx, parentId)) {
    ctx.fail(
      `${ctx.describe(id)} holds a component main: it cannot go inside ${ctx.describe(parentId)}, which is part of a component`,
    );
  }
}

// ---------------------------------------------------------------------------
// reparent
// ---------------------------------------------------------------------------

/**
 * The same layer as a board, in its place with its id. Taken out and put
 * back: no editor action changes a layer's type to a board's.
 */
function rectToBoard(ctx: PlanContext, s: ShapeRecord): void {
  const { id, parentId, frameId } = s as unknown as Record<'id' | 'parentId' | 'frameId', Uuid>;
  const index = ctx.children(parentId).indexOf(id);
  const board = {
    ...structuredClone(s),
    type: 'frame',
    shapes: [],
    // what reaches past it showed before
    showContent: true,
    ...(frameId === ROOT_ID ? {} : { hideInViewer: true }),
  };
  ctx.emit(
    { type: 'del-obj', pageId: ctx.pageId, id } as Change,
    {
      type: 'add-obj',
      pageId: ctx.pageId,
      id,
      obj: board,
      parentId,
      frameId,
      index,
    } as unknown as Change,
  );
}

/**
 * A rectangle that can become a board with nothing lost (an empty `<div>`
 * imports as one): not in a component, whose copies have its type, nor the
 * mask of a group or an operand of a boolean.
 */
function canBeBoard(ctx: PlanContext, s: ShapeRecord): boolean {
  const group = ctx.parentOf(s.id as Uuid);
  return (
    s.type === 'rect' &&
    !s['rx'] &&
    !s['ry'] &&
    !inAnyComponent(ctx, s.id as Uuid) &&
    group?.type !== 'bool' &&
    !(group?.['maskedGroup'] === true && ctx.children(group.id as Uuid)[0] === s.id)
  );
}

export function reparent(
  ctx: PlanContext,
  ids: Uuid[],
  parentId: Uuid,
  placement: Placement,
  pos?: { x?: number; y?: number },
): void {
  let parent = ctx.need0(parentId);
  if (parentId !== ROOT_ID && parent.type !== 'frame' && !isGroupLike(parent)) {
    if (!canBeBoard(ctx, parent))
      ctx.fail(
        `${ctx.describe(parentId)} is a ${String(parent.type)}: only boards, groups and the page root take children. Put it in a board first: {op:"wrap-in-board", ids:"${parentId}"}, then reparent with parent:"$N" (N: that op)`,
      );
    rectToBoard(ctx, parent);
    ctx.warn(
      `${ctx.describe(parentId)} was a rectangle, which holds no layers: it is now a board, same id and look`,
    );
    parent = ctx.need0(parentId);
  }
  if (parent['isVariantContainer'] === true) {
    const foreign = ids.filter((id) => ctx.need(id).parentId !== parentId);
    if (foreign.length) {
      ctx.fail(
        `${ctx.describe(parentId)} is a variant set: adding shapes to it is not an \`edit\` operation; use the \`components\` tool ({op:"add-variant"} to duplicate a variant, {op:"combine-as-variants"} to merge components into a set)`,
      );
    }
  }
  if (parentId !== ROOT_ID && (inComponentCopy(parent) || hasCopyAncestor(ctx, parentId))) {
    ctx.fail(`${ctx.describe(parentId)} is inside a component copy: its structure cannot change`);
  }
  ids = sortByZ(ctx, cleanLoops(ctx, ids));
  for (const id of ids) {
    if (id === parentId || ctx.ancestors(parentId).includes(id)) {
      ctx.fail(`cannot move ${ctx.describe(id)} into itself or one of its children`);
    }
    refuseCopyStructure(ctx, id, 'moving it out');
    // the set container moves like any board; a variant may only move inside its own set
    if (ctx.need(id).parentId !== parentId)
      refuseVariant(ctx, id, 'moving it out of its set', { allowContainer: true });
    refuseMainIntoComponent(ctx, id, parentId);
  }
  const oldParents = [...new Set(ids.map((id) => ctx.need(id).parentId as Uuid))];
  if (placement.cell && !isGrid(parent)) {
    ctx.warn(`cell: ${ctx.describe(parentId)} is not a grid board; the cell is ignored`);
    const { cell: _ignored, ...rest } = placement;
    placement = rest;
  }
  if (
    placement.cell &&
    oldParents.length === 1 &&
    oldParents[0] === parentId &&
    placement.index === undefined &&
    placement.above === undefined &&
    placement.below === undefined &&
    pos?.x === undefined &&
    pos?.y === undefined
  ) {
    // already in this grid: only its cell changes, as reorder {cell} (its
    // z-order and attributes stay; nothing to move)
    moveToCell(ctx, parentId, ids, placement.cell);
    return;
  }
  const index = placementIndex(ctx, parentId, placement, ids);
  const intoLayout = hasLayout(parent);
  const newRoot = parentId === ROOT_ID ? undefined : instanceRoot(ctx, parentId);
  const toRoot = parentId === ROOT_ID;

  // attributes that depend on the new parent (before the move, as Penpot)
  const { h, v } = defaultConstraints(ctx, parentId);
  for (const id of ids) {
    const s = ctx.need(id);
    const attrs: Rec = {};
    if (!intoLayout) Object.assign(attrs, layoutItemCleanup(s));
    if (!toRoot && parent.type === 'frame' && s.type === 'frame') attrs['hideInViewer'] = true;
    if (parent['blocked'] === true) attrs['blocked'] = true;
    if (Object.keys(attrs).length) ctx.mod(id, attrs);
    ctx.mod(id, { constraintsH: h, constraintsV: v }, { ignoreTouched: true });
  }
  // component-root bookkeeping
  for (const id of ids) {
    if (newRoot) {
      for (const d of [id, ...ctx.descendants(id)]) {
        if (ctx.shape(d)?.componentRoot === true) ctx.mod(d, { componentRoot: null });
      }
    } else {
      for (const head of childHeads(ctx, id)) {
        if (ctx.shape(head)?.componentRoot !== true) ctx.mod(head, { componentRoot: true });
      }
    }
  }
  // unmask groups whose mask leaves them
  for (const id of ids) {
    const p = ctx.parentOf(id);
    if (
      p &&
      p['maskedGroup'] === true &&
      ctx.children(p.id as Uuid)[0] === id &&
      p.id !== parentId
    ) {
      ctx.mod(p.id as Uuid, { maskedGroup: false });
      ctx.warn(
        `${ctx.describe(p.id as Uuid)} lost its mask (${ctx.describe(id)}) and is now a plain group`,
      );
    }
  }
  const empty = emptyGroupsAfter(ctx, ids, parentId);
  for (const old of oldParents) if (old !== parentId) freeGridCells(ctx, old, ids);

  ctx.emit(moveChange(ctx, parentId, ids, index));

  for (const g of empty) {
    ctx.warn(`group ${ctx.describe(g)} was left empty and was deleted (Penpot does the same)`);
    ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: g } as Change);
  }
  if (isGrid(parent))
    for (const [i, id] of ids.entries())
      assignGridCell(ctx, parentId, id, undefined, i === 0 ? placement.cell : undefined);
  for (const p of new Set([...oldParents, parentId])) if (ctx.shape(p)) fixFlexSizing(ctx, p);
  if (pos && (pos.x !== undefined || pos.y !== undefined)) {
    const origin = parentId === ROOT_ID ? { x: 0, y: 0 } : selrect(ctx.need(parentId));
    const box = joinSelrects(ids.map((id) => ctx.need(id)));
    const dx = pos.x !== undefined ? origin.x + pos.x - box.x : 0;
    const dy = pos.y !== undefined ? origin.y + pos.y - box.y : 0;
    const geo = new GeometryEdit(ctx);
    for (const id of ids) geo.transformTree(id, translation(dx, dy));
    geo.commit();
  }
  regObjects(ctx, [...oldParents.filter((p) => ctx.shape(p)), parentId]);
}

function selrect(s: ShapeRecord): { x: number; y: number; width: number; height: number } {
  return s.selrect as unknown as { x: number; y: number; width: number; height: number };
}

function joinSelrects(shapes: ShapeRecord[]): { x: number; y: number } {
  const g = groupGeometry(
    shapes.map((s) => ({ points: s.points as unknown as Array<{ x: number; y: number }> })),
  );
  return { x: g.selrect.x, y: g.selrect.y };
}

// ---------------------------------------------------------------------------
// reorder
// ---------------------------------------------------------------------------

/** A grid child to another cell of its grid (its z-order stays). */
function moveToCell(
  ctx: PlanContext,
  gridId: Uuid,
  ids: Uuid[],
  cell: NonNullable<Placement['cell']>,
): void {
  if (ids.length !== 1) ctx.fail('cell: move one layer at a time');
  replaceInGrid(ctx, gridId, ids, ids[0]!, undefined, cell);
}

export function reorder(
  ctx: PlanContext,
  ids: Uuid[],
  to: string | undefined,
  placement: Placement,
): void {
  // Same parent groups, handled in z-order (Penpot moves each selected shape on its own).
  const byParent = new Map<Uuid, Uuid[]>();
  for (const id of sortByZ(ctx, ids)) {
    const pid = ctx.need(id).parentId as Uuid;
    refuseCopyStructure(ctx, id, 'reordering it');
    byParent.set(pid, [...(byParent.get(pid) ?? []), id]);
  }
  for (const [pid, group] of byParent) {
    if (placement.cell) {
      // a grid child to another cell (its z-order stays)
      if (!isGrid(ctx.shape(pid))) {
        ctx.warn(`cell: ${ctx.describe(pid)} is not a grid board; the cell is ignored`);
        continue;
      }
      moveToCell(ctx, pid, group, placement.cell);
      continue;
    }
    const order = to === 'forward' || to === 'front' ? [...group].reverse() : group;
    for (const id of order) {
      const list = ctx.children(pid);
      const cur = list.indexOf(id);
      const rest = list.filter((x) => x !== id);
      let pos: number;
      switch (to) {
        case 'front':
          pos = rest.length - (group.length - 1 - group.indexOf(id));
          break;
        case 'back':
          pos = group.indexOf(id);
          break;
        case 'forward':
          pos = Math.min(rest.length, cur + 1);
          break;
        case 'backward':
          pos = Math.max(0, cur - 1);
          break;
        case undefined:
          pos = placementIndex(ctx, pid, placement, [id]);
          break;
        default:
          return ctx.fail(
            `unknown reorder target "${to}" (front, back, forward, backward or index/above/below)`,
          );
      }
      if (pos === cur) continue;
      ctx.emit(moveChange(ctx, pid, [id], pos));
    }
  }
}

// ---------------------------------------------------------------------------
// delete
// ---------------------------------------------------------------------------

export function deleteShapes(ctx: PlanContext, ids: Uuid[], force: boolean): void {
  ids = cleanLoops(ctx, ids);
  const toDelete: Uuid[] = [];
  for (const id of ids) {
    const s = ctx.need(id);
    if (hasCopyAncestor(ctx, id)) {
      // Penpot hides shapes inside copies instead of deleting them.
      ctx.mod(id, { hidden: true });
      ctx.warn(
        `${ctx.describe(id)} is inside a component copy: hidden instead of deleted, as Penpot does`,
      );
      continue;
    }
    if (s['variantId'] && s.mainInstance) refuseVariant(ctx, id, 'deleting');
    toDelete.push(id);
  }
  if (toDelete.length === 0) return;
  const all = new Set<Uuid>();
  for (const id of toDelete) for (const d of [id, ...ctx.descendants(id)]) all.add(d);
  const mains = [...all].filter((d) => {
    const s = ctx.shape(d);
    return (
      s?.mainInstance === true &&
      !!s.componentId &&
      (!s.componentFile || s.componentFile === ctx.work.id)
    );
  });
  if (mains.length && !force) {
    ctx.fail(
      `${mains.map((m) => ctx.describe(m)).join(', ')} ${mains.length > 1 ? 'are main component instances' : 'is a main component instance'}: deleting it deletes the component (its copies stay but lose their main). Pass force: true to do it (the component can be restored)`,
    );
  }
  const empty = emptyGroupsAfter(ctx, toDelete, null);
  for (const e of empty) for (const d of [e, ...ctx.descendants(e)]) all.add(d);
  const parents = [...new Set(toDelete.map((id) => ctx.need(id).parentId as Uuid))];

  // masks: deleting the mask turns the group into a plain one
  for (const id of toDelete) {
    const p = ctx.parentOf(id);
    if (
      p &&
      p['maskedGroup'] === true &&
      ctx.children(p.id as Uuid)[0] === id &&
      !all.has(p.id as Uuid)
    ) {
      ctx.mod(p.id as Uuid, { maskedGroup: false });
    }
  }
  // interactions leading to deleted boards, flows starting at them, their guides
  applyDeleteCleanup(ctx, all);
  for (const p of parents) freeGridCells(ctx, p, toDelete);

  for (const m of mains) {
    const s = ctx.need(m);
    ctx.warn(
      `component of main ${ctx.describe(m)} soft-deleted (restorable from the assets panel)`,
    );
    ctx.emit({ type: 'del-component', id: s.componentId as Uuid } as Change);
  }
  for (const id of toDelete) ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id } as Change);
  for (const e of empty) {
    if (!ctx.shape(e)) continue;
    ctx.warn(`group ${ctx.describe(e)} was left empty and was deleted (Penpot does the same)`);
    ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: e } as Change);
  }
  regObjects(
    ctx,
    parents.filter((p) => ctx.shape(p)),
  );
}

// ---------------------------------------------------------------------------
// duplicate
// ---------------------------------------------------------------------------

export interface DuplicateArgs {
  dx?: number;
  dy?: number;
  inPlace?: boolean;
  count?: number;
  name?: string;
  /** Where the (first) copy goes, as `move`'s `x` / `y`; further ones step by the same distance. */
  x?: number;
  y?: number;
  relativeTo?: 'parent' | 'page';
  /** Place among the siblings (default: right after the original). */
  place?: Placement;
}

/** What `x` / `y` count from: the parent board (Penpot's X/Y fields) or the page. */
export function originOf(
  ctx: PlanContext,
  s: ShapeRecord,
  relativeTo?: 'parent' | 'page',
): { x: number; y: number } {
  const frame = ctx.shape(s.frameId as Uuid);
  return relativeTo !== 'page' && frame && s.frameId !== ROOT_ID ? selrect(frame) : { x: 0, y: 0 };
}

/** Placed by its parent's flex / grid layout. */
function inLayout(ctx: PlanContext, s: ShapeRecord): boolean {
  return hasLayout(ctx.parentOf(s.id as Uuid)) && s['layoutItemAbsolute'] !== true;
}

export function duplicate(ctx: PlanContext, ids: Uuid[], args: DuplicateArgs): Uuid[] {
  ids = sortByZ(ctx, cleanLoops(ctx, ids));
  const count = args.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 100)
    ctx.fail(`count must be an integer in 1..100, got ${count}`);
  for (const id of ids) {
    const s = ctx.need(id);
    // Penpot `allow-duplicate?`
    if (inCopyNotHead(s) || (s.componentId && inComponentCopy(ctx.parentOf(id)))) {
      ctx.fail(
        `${ctx.describe(id)} is inside a component copy: duplicating it would change the copy's structure`,
      );
    }
    // A variant set duplicated whole (its container in the selection, at any
    // depth) is a new set with new components (Penpot `duplicate-variant`); a
    // variant alone is the components tool's add-variant.
    const sub = [id, ...ctx.descendants(id)];
    for (const d of sub) {
      const v = ctx.need(d);
      if (v['isVariantContainer'] === true) continue;
      if (v.mainInstance === true && sub.includes(v['variantId'] as Uuid)) continue;
      refuseVariant(ctx, d, 'duplicating');
    }
  }
  const created: Uuid[] = [];
  // each further copy goes right after the previous one (Penpot's repeated duplicate)
  const last = new Map<Uuid, Uuid>();
  const { place } = args;
  // placed copies go together, in the order they show in
  if (place && inLayout(ctx, ctx.need(ids[0]!)) && !flowsReversed(ctx.parentOf(ids[0]!)))
    ids.reverse();
  for (let k = 1; k <= count; k++) {
    for (const id of ids) {
      const s = ctx.need(id);
      const { x, y } = selrect(s);
      const origin = originOf(ctx, s, args.relativeTo);
      let dx = args.x !== undefined ? origin.x + args.x - x : (args.dx ?? 0);
      let dy = args.y !== undefined ? origin.y + args.y - y : (args.dy ?? 0);
      const asked = [args.dx, args.dy, args.x, args.y].some((v) => v !== undefined);
      if (k === 1 && (dx || dy) && inLayout(ctx, s))
        ctx.warn(
          `${ctx.describe(id)} is placed by the layout of ${ctx.describe(s.parentId as Uuid)}, and so is its copy: x / y / dx / dy do nothing (index, above or below choose its place)`,
        );
      if (!asked && !args.inPlace) {
        // calc-duplicate-delta: boards that are not component instances go to the right
        if (s.type === 'frame' && !s.componentId) dx = selrect(s).width + 50;
      }
      let name = args.name
        ? args.name.replaceAll('{name}', String(s.name)).replaceAll('{index}', String(k))
        : String(s.name);
      // a set's name is also its variants' and their components' (Penpot
      // `rename-variant`, what renaming the duplicate in the editor does)
      const renameSet = !!args.name && s['isVariantContainer'] === true;
      if (renameSet) {
        const clean = normalizePathName(name);
        if (!clean)
          ctx.fail(
            `"${name}" is not a usable variant set name (empty, or ending in "/") for the duplicate of ${ctx.describe(id)}`,
          );
        if (clean !== name && k === 1)
          ctx.warn(`variant set names are stored in path form: "${clean}"`);
        name = clean!;
      }
      const group = place ? (s.parentId as Uuid) : id;
      const prev = last.get(group);
      const made = cloneTree(
        ctx,
        id,
        dx * k,
        dy * k,
        name,
        prev ?? id,
        prev ? {} : (place ?? {}),
        renameSet,
      );
      // a flow starting at a duplicated board starts again at the copy; its guides are copied
      duplicatePageEntries(ctx, id, made, dx * k, dy * k);
      last.set(group, made);
      created.push(made);
    }
  }
  if (!args.inPlace) warnOverlaps(ctx, created);
  return created;
}

/**
 * Duplicated top-level boards that landed over other top-level boards (the
 * default place, the original's width + 50 to the right, is taken whatever
 * is there, as in Penpot's editor): where they are, what they cover and a
 * free spot right of the page's top-level boards.
 */
function warnOverlaps(ctx: PlanContext, created: readonly Uuid[]): void {
  const top = ((ctx.shape(ROOT_ID)?.shapes ?? []) as Uuid[])
    .map((id) => ctx.shape(id))
    .filter((s): s is ShapeRecord => !!s && s.type === 'frame');
  const box = (s: ShapeRecord) => selrect(s);
  const right = Math.max(...top.map((s) => box(s).x + box(s).width));
  for (const id of created) {
    const s = ctx.shape(id);
    if (!s || s.parentId !== ROOT_ID || s.type !== 'frame') continue;
    const a = box(s);
    const over = top.filter((o) => {
      if (o.id === id) return false;
      const b = box(o);
      return (
        Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 &&
        Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5
      );
    });
    if (!over.length) continue;
    const r = (n: number) => Math.round(n * 100) / 100;
    const names = over
      .slice(0, 5)
      .map((o) => `"${String(o.name)}" ${o.id}`)
      .join(', ');
    ctx.warn(
      `duplicate "${String(s.name)}" ${id} landed at ${r(a.x)},${r(a.y)} ${r(a.width)}×${r(a.height)}, over top-level board${over.length > 1 ? 's' : ''} ${names}${over.length > 5 ? ` and ${over.length - 5} more` : ''}; a free spot: edit {op:"move", ids:"${id}", x:${Math.ceil(right + 50)}, y:${r(a.y)}, relativeTo:"page"}`,
    );
  }
}

/**
 * Clone `id`'s subtree, moved by (dx, dy), at `place`, else next to the
 * sibling `after`: right above it in the layers, right after it on screen in
 * a layout. Returns the new root id.
 */
function cloneTree(
  ctx: PlanContext,
  id: Uuid,
  dx: number,
  dy: number,
  name: string,
  after: Uuid,
  place: Placement,
  /** `id` is a variant set renamed `name`: its variant mains and their components take it too. */
  renameSet = false,
): Uuid {
  const src = ctx.need(id);
  const parentId = src.parentId as Uuid;
  const all = [id, ...ctx.descendants(id)];
  const idsMap = new Map<Uuid, Uuid>(all.map((x) => [x, ctx.newId()]));
  const parentInComponent = parentId !== ROOT_ID && inAnyComponent(ctx, parentId);
  // variants duplicated with their set: a new component each, in the new set
  // (Penpot `duplicate-variant` → `generate-duplicate-component`)
  const newComponent = new Map<Uuid, Uuid>(); // variant main → its new component id
  for (const x of all) {
    const s = ctx.shape(x)!;
    if (s.mainInstance === true && s.componentId && idsMap.has(s['variantId'] as Uuid))
      newComponent.set(x, ctx.newId());
  }
  // shapes inside any other main instance tree become a copy of it
  const mainTree = new Map<Uuid, Uuid>(); // shape → root of its main tree
  for (const x of all) {
    const s = ctx.shape(x)!;
    if (s.mainInstance === true && s.componentId && !newComponent.has(x))
      for (const d of [x, ...ctx.descendants(x)]) if (!mainTree.has(d)) mainTree.set(d, x);
  }
  const index =
    (place.index ?? place.above ?? place.below) !== undefined
      ? placementIndex(ctx, parentId, place, [])
      : ctx.children(parentId).indexOf(after) +
        (inLayout(ctx, src) && !flowsReversed(ctx.shape(parentId)) ? 0 : 1);
  const newRoot = idsMap.get(id)!;
  // the clone's parent chain, to decide componentRoot
  const inComponentAfter = new Map<Uuid, boolean>();
  for (const x of all) {
    const s = ctx.shape(x)!;
    const old = s.parentId as Uuid;
    const n: ShapeRecord = structuredClone(s);
    n.id = idsMap.get(x)!;
    n.parentId = x === id ? parentId : idsMap.get(old)!;
    n.frameId = (idsMap.get(s.frameId as Uuid) ?? s.frameId) as ShapeRecord['frameId'];
    if (x === id || (renameSet && newComponent.has(x) && s['variantId'] === id)) n.name = name;
    if (Array.isArray(s['shapes'])) n['shapes'] = [];
    delete n['useForThumbnail'];
    if (n['layoutGridCells']) {
      const cells = n['layoutGridCells'] as Record<string, Rec>;
      n['layoutGridCells'] = Object.fromEntries(
        Object.entries(cells).map(([k, c]) => [
          k,
          { ...c, shapes: ((c['shapes'] as Uuid[]) ?? []).map((sid) => idsMap.get(sid) ?? sid) },
        ]),
      );
    }
    if (Array.isArray(n['interactions'])) {
      (n as Rec)['interactions'] = (n['interactions'] as unknown as Rec[]).map((i) =>
        typeof i['destination'] === 'string' && idsMap.has(i['destination'] as Uuid)
          ? { ...i, destination: idsMap.get(i['destination'] as Uuid) }
          : i,
      );
    }
    // components
    const parentInComp = x === id ? parentInComponent : inComponentAfter.get(old) === true;
    if (newComponent.has(x)) {
      n.componentId = newComponent.get(x)! as ShapeRecord['componentId'];
      (n as Rec)['variantId'] = idsMap.get(s['variantId'] as Uuid);
    } else if (mainTree.has(x)) {
      // instantiate instead of creating a second main (`generate-duplicate-component-change`)
      n.shapeRef = x as ShapeRecord['shapeRef'];
      delete n.mainInstance;
      delete n.touched;
      delete n['variantId'];
      delete n['variantName'];
      if (mainTree.get(x) === x) {
        if (parentInComp) delete n.componentRoot;
        else n.componentRoot = true;
      } else {
        delete n.componentRoot;
      }
    } else if (s.componentId) {
      if (parentInComp) delete n.componentRoot;
      else n.componentRoot = true;
    }
    inComponentAfter.set(x, parentInComp || !!n.componentId || !!n.shapeRef);
    // geometry
    if (dx !== 0 || dy !== 0) {
      Object.assign(n, moveShape(n as unknown as StoredGeometry, dx, dy));
      if (n.type === 'text' && Array.isArray(n['positionData'])) {
        (n as Rec)['positionData'] = (n['positionData'] as unknown as Rec[]).map((e) => ({
          ...e,
          x: (e['x'] as number) + dx,
          y: (e['y'] as number) + dy,
        }));
      }
    }
    ctx.emit({
      type: 'add-obj',
      pageId: ctx.pageId,
      id: n.id,
      obj: n,
      parentId: n.parentId,
      frameId: n.frameId,
      index: x === id ? index : null,
    } as unknown as Change);
  }
  const [setPath, setName] = splitGroupName(name);
  for (const [mainId, componentId] of newComponent) {
    const comp = getComponent(ctx.work, ctx.need(mainId).componentId as Uuid);
    if (!comp) ctx.fail(`component of variant ${ctx.describe(mainId)} not found`);
    const renamed = renameSet && comp!.variantId === id;
    ctx.emit({
      type: 'add-component',
      id: componentId,
      name: renamed ? setName : comp!.name,
      path: renamed ? setPath : (comp!.path ?? ''),
      mainInstanceId: idsMap.get(mainId)!,
      mainInstancePage: ctx.pageId,
      variantId: idsMap.get(comp!.variantId as Uuid)!,
      ...(comp!.variantProperties?.length
        ? { variantProperties: structuredClone(comp!.variantProperties) }
        : {}),
      ...(comp!.annotation ? { annotation: comp!.annotation } : {}),
    } as unknown as Change);
  }
  for (const set of all.filter((x) => ctx.shape(x)?.['isVariantContainer'] === true)) {
    const n = [...newComponent.keys()].filter((m) => ctx.shape(m)?.parentId === set).length;
    const what = `variant set ${ctx.describe(set)} duplicated as a new set ${idsMap.get(set)} of ${n} variant${n === 1 ? '' : 's'} with their own components`;
    ctx.warn(
      renameSet && set === id
        ? `${what}, named "${name}" (its variants and components too)`
        : `${what}, named as the original (rename it: components {op:"rename-variant-set", component:"${idsMap.get(set)}", name}, or duplicate with name)`,
    );
  }
  if (mainTree.has(id)) {
    ctx.warn(
      `${ctx.describe(id)} is a main component: the duplicate is a copy of it, not a second main (as in Penpot)`,
    );
  }
  if (place.cell) assignGridCell(ctx, parentId, newRoot, undefined, place.cell);
  else insertInGrid(ctx, parentId, newRoot, after);
  regObjects(ctx, [parentId]);
  return newRoot;
}

// ---------------------------------------------------------------------------
// group / ungroup / wrap-in-board
// ---------------------------------------------------------------------------

export function siblingsFor(
  ctx: PlanContext,
  ids: Uuid[],
  what: string,
): { parentId: Uuid; ordered: Uuid[] } {
  ids = cleanLoops(ctx, ids);
  if (ids.length === 0) ctx.fail(`${what}: nothing to ${what}`);
  const parents = new Set(ids.map((id) => ctx.need(id).parentId as Uuid));
  if (parents.size > 1) {
    ctx.fail(
      `${what}: the shapes must share one parent (they are in ${[...parents].map((p) => ctx.describe(p)).join(', ')}); reparent them first`,
    );
  }
  for (const id of ids) {
    refuseCopyStructure(ctx, id, what);
    refuseVariant(ctx, id, what);
  }
  const parentId = [...parents][0]!;
  const parent = ctx.need0(parentId);
  if (parentId !== ROOT_ID && (inComponentCopy(parent) || hasCopyAncestor(ctx, parentId))) {
    ctx.fail(`${what}: ${ctx.describe(parentId)} is inside a component copy`);
  }
  // back-to-front, like the parent's list
  const list = ctx.children(parentId);
  return { parentId, ordered: [...ids].sort((a, b) => list.indexOf(a) - list.indexOf(b)) };
}

function boxOf(ctx: PlanContext, ids: Uuid[]) {
  return groupGeometry(
    ids.map((id) => ({
      points: ctx.need(id).points as unknown as Array<{ x: number; y: number }>,
    })),
  );
}

export function groupShapes(ctx: PlanContext, ids: Uuid[], name?: string): Uuid {
  const { parentId, ordered } = siblingsFor(ctx, ids, 'group');
  const parent = ctx.need0(parentId);
  const top = ordered[ordered.length - 1]!;
  const topCell = cellOf(ctx, parentId, top);
  const g = boxOf(ctx, ordered);
  const id = ctx.newId();
  const frameId = (parent.type === 'frame' ? parentId : parent.frameId) as Uuid;
  const group: Rec = {
    id,
    type: 'group',
    name: name ?? 'Group',
    x: g.x,
    y: g.y,
    width: g.width,
    height: g.height,
    rotation: 0,
    selrect: g.selrect,
    points: g.points,
    transform: g.transform,
    transformInverse: g.transformInverse,
    parentId,
    frameId,
    shapes: [],
    fills: [],
    strokes: [],
    proportion: 1,
    proportionLock: false,
  };
  const index = ctx.children(parentId).indexOf(top) + 1;
  ctx.emit({
    type: 'add-obj',
    pageId: ctx.pageId,
    id,
    obj: group,
    parentId,
    frameId,
    index,
  } as unknown as Change);
  for (const c of ordered) {
    const s = ctx.need(c);
    ctx.mod(c, { constraintsH: 'scale', constraintsV: 'scale', ...layoutItemCleanup(s) });
  }
  const empty = emptyGroupsAfter(ctx, ordered, parentId);
  ctx.emit({ type: 'mov-objects', pageId: ctx.pageId, parentId: id, shapes: ordered } as Change);
  if (isGrid(parent)) {
    replaceInGrid(ctx, parentId, ordered, id, topCell);
  }
  for (const e of empty)
    if (ctx.shape(e)) ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: e } as Change);
  regObjects(ctx, [id]);
  return id;
}

export function ungroup(ctx: PlanContext, ids: Uuid[]): Uuid[] {
  const released: Uuid[] = [];
  for (const id of cleanLoops(ctx, ids)) {
    const s = ctx.need(id);
    if (!isGroupLike(s) && s.type !== 'frame') {
      ctx.fail(
        `${ctx.describe(id)} is a ${String(s.type)}: only groups, booleans and boards can be ungrouped`,
      );
    }
    if (s.componentId)
      ctx.fail(
        `${ctx.describe(id)} is a component instance: components cannot be ungrouped (detach it first)`,
      );
    refuseCopyStructure(ctx, id, 'ungrouping');
    refuseVariant(ctx, id, 'ungrouping');
    const parentId = s.parentId as Uuid;
    const kids = ctx.children(id);
    if (s.type === 'frame' && hasLayout(s)) {
      for (const k of kids) ctx.mod(k, layoutItemCleanup(ctx.need(k)));
    }
    if (s['maskedGroup'] === true)
      ctx.warn(
        `${ctx.describe(id)} was masked: its mask ${ctx.describe(kids[0]!)} is now a normal shape`,
      );
    const cell = cellOf(ctx, parentId, id);
    const at = ctx.children(parentId).indexOf(id) + 1;
    if (kids.length) {
      ctx.emit({
        type: 'mov-objects',
        pageId: ctx.pageId,
        parentId,
        shapes: kids,
        index: at,
      } as Change);
    }
    if (isGrid(ctx.shape(parentId))) {
      freeGridCells(ctx, parentId, [id]);
      kids.forEach((k, i) =>
        assignGridCell(ctx, parentId, k, i === kids.length - 1 ? cell : undefined),
      );
    }
    ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id } as Change);
    released.push(...kids);
    regObjects(ctx, [parentId]);
  }
  return released;
}

export function wrapInBoard(
  ctx: PlanContext,
  ids: Uuid[],
  opts: { name?: string; layout?: 'flex' | 'grid'; props?: SetProps },
  applyProps: (id: Uuid, props: SetProps) => void,
): Uuid {
  const { parentId, ordered } = siblingsFor(ctx, ids, 'wrap-in-board');
  const parent = ctx.need0(parentId);
  const top = ordered[ordered.length - 1]!;
  const topCell = cellOf(ctx, parentId, top);
  const g = boxOf(ctx, ordered);
  const id = ctx.newId();
  const frameId = (parent.type === 'frame' ? parentId : parent.frameId) as Uuid;
  const nested = frameId !== ROOT_ID;
  const board: Rec = {
    id,
    type: 'frame',
    name: opts.name ?? 'Board',
    x: g.x,
    y: g.y,
    width: g.width,
    height: g.height,
    rotation: 0,
    selrect: g.selrect,
    points: g.points,
    transform: g.transform,
    transformInverse: g.transformInverse,
    parentId,
    frameId,
    shapes: [],
    fills: nested ? [] : [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
    strokes: [],
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    proportion: 1,
    proportionLock: false,
    hideFillOnExport: false,
    ...(nested ? { hideInViewer: true, showContent: true } : {}),
  };
  // a single child of a layout keeps its layout-item props on the new board
  if (ordered.length === 1 && hasLayout(parent)) {
    const only = ctx.need(ordered[0]!);
    for (const [k, v] of Object.entries(only))
      if (k.startsWith('layoutItem') && v !== undefined) board[k] = structuredClone(v);
  }
  const index = ctx.children(parentId).indexOf(top) + 1;
  ctx.emit({
    type: 'add-obj',
    pageId: ctx.pageId,
    id,
    obj: board,
    parentId,
    frameId,
    index,
  } as unknown as Change);
  for (const c of ordered) {
    if (ctx.need(c).type === 'frame') ctx.mod(c, { hideInViewer: true });
  }
  const empty = emptyGroupsAfter(ctx, ordered, parentId);
  ctx.emit({
    type: 'mov-objects',
    pageId: ctx.pageId,
    parentId: id,
    shapes: ordered,
    index: 0,
  } as Change);
  if (isGrid(parent)) {
    replaceInGrid(ctx, parentId, ordered, id, topCell);
  }
  for (const e of empty)
    if (ctx.shape(e)) ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: e } as Change);
  if (opts.layout || opts.props) {
    // Penpot's "add flex layout" on a selection: direction, gap and padding
    // from where the shapes are (the caller's props win), the new board
    // hugs, and children that filled their old parent become fixed.
    const params =
      opts.layout === 'flex'
        ? calculateFlexParams(
            [...ordered].reverse().map((c) => ctx.need(c) as unknown as ParamShape),
            { x: g.selrect.x, y: g.selrect.y },
          )
        : undefined;
    applyProps(id, {
      ...(opts.layout ? { layout: opts.layout } : {}),
      ...(params as SetProps | undefined),
      ...opts.props,
    });
    if (opts.layout) {
      const sizing: Rec = {};
      if (!opts.props?.layoutItemHSizing) sizing['layoutItemHSizing'] = 'auto';
      if (!opts.props?.layoutItemVSizing) sizing['layoutItemVSizing'] = 'auto';
      if (Object.keys(sizing).length) ctx.mod(id, sizing);
      for (const c of ordered) {
        const k = ctx.need(c);
        const fix: Rec = {};
        if (k['layoutItemHSizing'] === 'fill') fix['layoutItemHSizing'] = 'fix';
        if (k['layoutItemVSizing'] === 'fill') fix['layoutItemVSizing'] = 'fix';
        if (Object.keys(fix).length) ctx.mod(c, fix);
      }
    }
  }
  regObjects(ctx, [parentId]);
  return id;
}
