/**
 * Layer-tree helpers shared by the structural ops: z-order, placement,
 * layout-item cleanup, grid cells, component-root bookkeeping. Each mirrors
 * a piece of Penpot's `generate-relocate` (common/logic/shapes.cljc) or
 * `types/shape/layout.cljc`, re-expressed here.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { inComponentCopy, ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import type { Placement } from './types.ts';

type Rec = Record<string, unknown>;

export function isGroupLike(s: ShapeRecord | undefined): boolean {
  return s?.type === 'group' || s?.type === 'bool';
}

export function hasLayout(s: ShapeRecord | undefined): boolean {
  return s?.['layout'] === 'flex' || s?.['layout'] === 'grid';
}

export function isFlex(s: ShapeRecord | undefined): boolean {
  return s?.['layout'] === 'flex';
}

export function isGrid(s: ShapeRecord | undefined): boolean {
  return s?.['layout'] === 'grid';
}

/** Penpot `has-any-copy-parent?`: some ancestor is a component copy shape. */
export function hasCopyAncestor(ctx: PlanContext, id: Uuid): boolean {
  return ctx.ancestors(id).some((a) => a !== ROOT_ID && inComponentCopy(ctx.shape(a)));
}

/** Penpot `in-component-copy-not-head?`: part of a copy, but not its head. */
export function inCopyNotHead(s: ShapeRecord | undefined): boolean {
  return inComponentCopy(s) && !s?.componentId;
}

/** Inside a component (main or copy) at any level, the shape itself included. */
export function inAnyComponent(ctx: PlanContext, id: Uuid): boolean {
  return [id, ...ctx.ancestors(id)].some((a) => {
    const s = ctx.shape(a);
    return (
      !!s && a !== ROOT_ID && (!!s.componentId || inComponentCopy(s) || s.mainInstance === true)
    );
  });
}

/** Nearest ancestor-or-self that is an instance root (`componentRoot`). */
export function instanceRoot(ctx: PlanContext, id: Uuid): Uuid | undefined {
  return [id, ...ctx.ancestors(id)].find(
    (a) => a !== ROOT_ID && ctx.shape(a)?.componentRoot === true,
  );
}

/** Ids sorted back-to-front by their position in the page tree (Penpot `order-by-indexed-shapes`, reversed). */
export function sortByZ(ctx: PlanContext, ids: Uuid[]): Uuid[] {
  const rank = new Map<Uuid, number>();
  let n = 0;
  const walk = (id: Uuid) => {
    for (const k of ctx.children(id)) {
      rank.set(k, n++);
      walk(k);
    }
  };
  walk(ROOT_ID);
  return [...ids].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
}

/** Drop ids that have an ancestor in the same list (Penpot `clean-loops`). */
export function cleanLoops(ctx: PlanContext, ids: Uuid[]): Uuid[] {
  const set = new Set(ids);
  return ids.filter((id) => !ctx.ancestors(id).some((a) => set.has(a)));
}

/**
 * Final position (in the parent's list without `moving`) for a placement.
 * Default: in front of every sibling.
 */
export function placementIndex(
  ctx: PlanContext,
  parentId: Uuid,
  p: Placement,
  moving: Uuid[],
): number {
  const rest = ctx.children(parentId).filter((x) => !moving.includes(x));
  const parent = ctx.shape(parentId);
  if (p.index !== undefined && !Number.isInteger(p.index)) {
    ctx.fail(`index must be an integer, got ${p.index}`);
  }
  const sib = (p.above ?? p.below) as Uuid | undefined;
  if (sib !== undefined && !rest.includes(sib)) {
    ctx.fail(`${ctx.describe(sib)} is not a child of ${ctx.describe(parentId)}`);
  }
  if (isFlex(parent)) {
    // Visual order: Penpot lays a flex row/column out from the end of
    // `shapes` (left→right / top→bottom), the reversed directions from the
    // start. `index` counts in that order (0 = first, -1 = last), `above` is
    // right before a sibling and `below` right after; default: last.
    const reverse = String(parent!['layoutFlexDir'] ?? 'row').endsWith('reverse');
    const visual = reverse ? rest : [...rest].reverse();
    let v: number;
    if (sib !== undefined) v = visual.indexOf(sib) + (p.above !== undefined ? 0 : 1);
    else if (p.index !== undefined) v = p.index < 0 ? visual.length + 1 + p.index : p.index;
    else v = visual.length;
    v = Math.max(0, Math.min(visual.length, v));
    return reverse ? v : rest.length - v;
  }
  if (sib !== undefined) {
    const at = rest.indexOf(sib);
    return p.above !== undefined ? at + 1 : at;
  }
  if (p.index !== undefined) {
    const i = p.index < 0 ? rest.length + 1 + p.index : p.index;
    return Math.max(0, Math.min(rest.length, i));
  }
  return rest.length;
}

/** `mov-objects` that leaves `ids` (in this order) at final position `pos` of `parentId`. */
export function moveChange(ctx: PlanContext, parentId: Uuid, ids: Uuid[], pos: number): Change {
  const list = ctx.children(parentId);
  const rest = list.filter((x) => !ids.includes(x));
  // insert-at-index counts on the current list, moving shapes included
  const index = pos >= rest.length ? list.length : list.indexOf(rest[pos]!);
  return { type: 'mov-objects', pageId: ctx.pageId, parentId, shapes: ids, index } as Change;
}

/** Penpot `remove-layout-item-data` (+ `unapply-layout-item-tokens`) as attrs for `ctx.mod`. */
export function layoutItemCleanup(s: ShapeRecord): Rec {
  const out: Rec = {};
  for (const k of [
    'layoutItemMargin',
    'layoutItemMarginType',
    'layoutItemMaxH',
    'layoutItemMinH',
    'layoutItemMaxW',
    'layoutItemMinW',
    'layoutItemAlignSelf',
    'layoutItemAbsolute',
    'layoutItemZIndex',
  ]) {
    if (s[k] !== undefined && s[k] !== null) out[k] = null;
  }
  if (
    s['layoutItemHSizing'] !== undefined &&
    (!hasLayout(s) || s['layoutItemHSizing'] === 'fill')
  ) {
    out['layoutItemHSizing'] = null;
  }
  if (
    s['layoutItemVSizing'] !== undefined &&
    (!hasLayout(s) || s['layoutItemVSizing'] === 'fill')
  ) {
    out['layoutItemVSizing'] = null;
  }
  const tokens = s['appliedTokens'] as Record<string, string> | undefined;
  if (tokens) {
    const drop = [
      'layoutItemMinW',
      'layoutItemMaxW',
      'layoutItemMinH',
      'layoutItemMaxH',
      'm1',
      'm2',
      'm3',
      'm4',
    ];
    if (drop.some((k) => k in tokens)) {
      const next = { ...tokens };
      for (const k of drop) delete next[k];
      out['appliedTokens'] = next;
    }
  }
  return out;
}

/** Penpot `default-constraints-h/v` for a shape under `parentId`. */
export function defaultConstraints(
  ctx: PlanContext,
  parentId: Uuid,
): { h: string | null; v: string | null } {
  if (parentId === ROOT_ID) return { h: null, v: null };
  const parent = ctx.shape(parentId);
  if (parent?.type === 'frame') return { h: 'left', v: 'top' };
  return { h: 'scale', v: 'scale' };
}

function isCol(s: ShapeRecord): boolean {
  return String(s['layoutFlexDir'] ?? 'row').startsWith('column');
}

/**
 * Penpot `change-h-sizing?` / `change-v-sizing?`: the axes on which a
 * hugging flex board must turn `fix` because of its `fill` children (a
 * column hugging its width whose in-flow children all fill it, a row with
 * one child filling it; the height alike). Hugging there would collapse them.
 */
export function hugAxesToFix(
  p: ShapeRecord,
  kids: readonly ShapeRecord[],
): { h: boolean; v: boolean } {
  if (!isFlex(p)) return { h: false, v: false };
  const inFlow = kids.filter((k) => k['layoutItemAbsolute'] !== true);
  const fillW = (k: ShapeRecord) => k['layoutItemHSizing'] === 'fill';
  const fillH = (k: ShapeRecord) => k['layoutItemVSizing'] === 'fill';
  return {
    h: p['layoutItemHSizing'] === 'auto' && (isCol(p) ? inFlow.every(fillW) : inFlow.some(fillW)),
    v: p['layoutItemVSizing'] === 'auto' && (isCol(p) ? kids.some(fillH) : kids.every(fillH)),
  };
}

/** Penpot `change-h-sizing?` / `change-v-sizing?`: an auto-sized flex parent whose children fill turns `fix`. */
export function fixFlexSizing(ctx: PlanContext, parentId: Uuid): void {
  const p = ctx.shape(parentId);
  if (!p || !isFlex(p)) return;
  const kids = ctx
    .children(parentId)
    .map((k) => ctx.shape(k)!)
    .filter(Boolean);
  const inFlow = kids.filter((k) => k['layoutItemAbsolute'] !== true);
  const fix = hugAxesToFix(p, kids);
  const attrs: Rec = {};
  if (fix.h) attrs['layoutItemHSizing'] = 'fix';
  if (fix.v) attrs['layoutItemVSizing'] = 'fix';
  if (Object.keys(attrs).length) {
    ctx.mod(parentId, attrs);
    const axes = Object.keys(attrs).map((k) => (k === 'layoutItemHSizing' ? 'width' : 'height'));
    const sr = p.selrect as unknown as { width: number; height: number } | undefined;
    const size = sr ? ` at ${+sr.width.toFixed(2)}×${+sr.height.toFixed(2)}` : '';
    const back = Object.keys(attrs)
      .map((k) => `${k}: 'auto'`)
      .join(', ');
    // Penpot's rule (`change-h/v-sizing?`) also fires on an emptied board:
    // "every child fills" holds when there are none.
    const why =
      inFlow.length === 0
        ? 'is now empty: Penpot keeps a hugging board at its last size as fixed'
        : `has children that fill its ${axes.join(' and ')}: Penpot switches a hugging board to fixed`;
    ctx.warn(
      `${ctx.describe(parentId)} ${why} (${axes.join(' and ')} fixed${size}); to hug again: edit set { ${back} }`,
    );
  }
}

type Cell = Rec & { id: string; row: number; column: number; shapes: string[]; position?: string };

/** Remove `ids` from the grid cells of `gridId`. */
export function freeGridCells(ctx: PlanContext, gridId: Uuid, ids: Uuid[]): void {
  const g = ctx.shape(gridId);
  if (!isGrid(g)) return;
  const cells = (g!['layoutGridCells'] ?? {}) as Record<string, Cell>;
  let changed = false;
  const next: Record<string, Cell> = {};
  for (const [k, c] of Object.entries(cells)) {
    const shapes = (c.shapes ?? []).filter((s) => !ids.includes(s as Uuid));
    if (shapes.length !== (c.shapes ?? []).length) changed = true;
    next[k] = { ...c, shapes };
  }
  if (changed) ctx.mod(gridId, { layoutGridCells: next });
}

/** Put `id` in the first free auto cell of grid `gridId` (Penpot `assign-cells`, simplified). */
export function assignGridCell(
  ctx: PlanContext,
  gridId: Uuid,
  id: Uuid,
  preferCell?: string,
): void {
  const g = ctx.shape(gridId);
  if (!isGrid(g)) return;
  const cells = (g!['layoutGridCells'] ?? {}) as Record<string, Cell>;
  if (Object.values(cells).some((c) => (c.shapes ?? []).includes(id))) return;
  if (ctx.shape(id)?.['layoutItemAbsolute'] === true) return;
  let target: Cell | undefined = preferCell ? cells[preferCell] : undefined;
  if (!target) {
    target = Object.values(cells)
      .filter((c) => (c.shapes ?? []).length === 0 && (c.position ?? 'auto') === 'auto')
      .sort((a, b) => a.row - b.row || a.column - b.column)[0];
  }
  if (!target) {
    ctx.warn(
      `grid ${ctx.describe(gridId)} has no free cell for ${ctx.describe(id)}; Penpot adds a track for it on the next edit in the editor`,
    );
    return;
  }
  ctx.mod(gridId, {
    layoutGridCells: { ...cells, [target.id]: { ...target, shapes: [id] } },
  });
}

/** The grid cell holding `id`, if any. */
export function cellOf(ctx: PlanContext, gridId: Uuid, id: Uuid): string | undefined {
  const g = ctx.shape(gridId);
  if (!isGrid(g)) return undefined;
  const cells = (g!['layoutGridCells'] ?? {}) as Record<string, Cell>;
  return Object.values(cells).find((c) => (c.shapes ?? []).includes(id))?.id;
}

/**
 * Groups that would be left empty once `removed` leave them, cascading up
 * (Penpot `get-empty-groups-after-group-creation` / `groups-to-delete`).
 * Boards are never removed; `keep` is never removed.
 */
export function emptyGroupsAfter(ctx: PlanContext, removed: Uuid[], keep: Uuid | null): Uuid[] {
  const gone = new Set<Uuid>(removed);
  const out: Uuid[] = [];
  const queue = [...new Set(removed.map((id) => ctx.shape(id)?.parentId as Uuid).filter(Boolean))];
  while (queue.length) {
    const pid = queue.shift()!;
    const p = ctx.shape(pid);
    if (!p || pid === ROOT_ID || pid === keep || !isGroupLike(p) || gone.has(pid)) continue;
    if (ctx.children(pid).every((k) => gone.has(k))) {
      gone.add(pid);
      out.push(pid);
      queue.push(p.parentId as Uuid);
    }
  }
  return out;
}

/** Groups in the chain of `ids` (for `reg-objects`). */
export function groupAncestors(ctx: PlanContext, ids: Uuid[]): Uuid[] {
  const out = new Set<Uuid>();
  for (const id of ids) {
    for (const a of [id, ...ctx.ancestors(id)]) if (isGroupLike(ctx.shape(a))) out.add(a);
  }
  return [...out];
}

export function regObjects(ctx: PlanContext, ids: Uuid[]): void {
  const live = groupAncestors(
    ctx,
    ids.filter((id) => ctx.shape(id)),
  );
  if (live.length) ctx.emit({ type: 'reg-objects', pageId: ctx.pageId, shapes: live } as Change);
}

/** Heads of the component instances inside `id` (itself if it is one), Penpot `get-child-heads`. */
export function childHeads(ctx: PlanContext, id: Uuid): Uuid[] {
  const s = ctx.shape(id);
  if (!s) return [];
  if (s.componentId) return [id];
  return ctx.children(id).flatMap((k) => childHeads(ctx, k));
}
