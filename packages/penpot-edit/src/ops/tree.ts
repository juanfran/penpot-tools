/**
 * Layer-tree helpers shared by the structural ops: z-order, placement,
 * layout-item cleanup, grid cells, component-root bookkeeping. Each mirrors
 * a piece of Penpot's `generate-relocate` (common/logic/shapes.cljc) or
 * `types/shape/layout.cljc`, re-expressed here.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { inComponentCopy, ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { autoCell, sortedCells } from '../layout/grid-cells.ts';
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

/** A flex board that shows `shapes` from its start (`row-reverse`, `column-reverse`). */
export function flowsReversed(s: ShapeRecord | undefined): boolean {
  return isFlex(s) && String(s!['layoutFlexDir'] ?? 'row').endsWith('reverse');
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
    const reverse = flowsReversed(parent);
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

export function isCol(s: ShapeRecord): boolean {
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

/**
 * Where a shape goes in a grid: a cell by its 1-based `row` / `column`
 * (spanning `rowSpan` × `columnSpan` cells, which must be free), or a named
 * `area`. Without it: the first free auto cell.
 */
export interface GridCellPlace {
  row?: number;
  column?: number;
  rowSpan?: number;
  columnSpan?: number;
  area?: string;
}

/**
 * A safety bound on what a `cell` may grow a grid to (Penpot sets none):
 * every row adds a cell per column, and the whole cell map is sent on each
 * write of the grid. Measured at 20000 cells (1000 rows × 20): ~0.3 s to
 * plan, 0.1 s to encode a 3.3 MB update; past that a typo like `row: 1e9`
 * would hang the write.
 */
const GRID_MAX_ROWS = 1000;
const GRID_MAX_CELLS = 20_000;

/**
 * What is wrong with the shape of a `cell` argument, or undefined:
 * `row` / `column` / `rowSpan` / `columnSpan` integers ≥ 1, or `area` a
 * name (not both). Nothing is coerced. A row or a column alone is no
 * problem: `placeInGrid` places it nearest and says so.
 */
export function gridCellProblem(cell: unknown): string | undefined {
  const usage = 'cell: {row, column, rowSpan?, columnSpan?} (integers ≥ 1) or {area: "name"}';
  if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return usage;
  const c = cell as Record<string, unknown>;
  for (const [k, v] of Object.entries(c)) {
    if (k === 'area') {
      if (typeof v !== 'string' || !v.trim()) return `cell.area: a grid area name (${usage})`;
    } else if (['row', 'column', 'rowSpan', 'columnSpan'].includes(k)) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1)
        return `cell.${k}: ${JSON.stringify(v)} is not an integer ≥ 1 (${usage})`;
    } else return `cell.${k}: unknown (${usage})`;
  }
  if (c['area'] !== undefined && Object.keys(c).length > 1)
    return `cell: area or row / column, not both (${usage})`;
  if (!Object.keys(c).length) return `cell: a row, a column or an area (${usage})`;
  return undefined;
}

/**
 * The grid attributes with `id` placed (`layoutGridCells`, plus
 * `layoutGridRows` when rows were added): `at` when it can be honoured (its
 * cell becomes `manual`, merged across its span; a row alone takes that
 * row's first free column, a column alone its first free row, a span alone
 * the first place it fits), else `preferCell`, else the first free auto
 * cell, else a new `auto` row (Penpot adds a track for a shape with no free
 * cell). `note` says what was not honoured and where it went. Throws only
 * past the safety bound (`GRID_MAX_ROWS`, `GRID_MAX_CELLS`).
 */
export function placeInGrid(
  grid: ShapeRecord,
  id: Uuid,
  newId: () => Uuid,
  at?: GridCellPlace,
  preferCell?: string,
  /** Layers the same write moves away later: the cells they hold are not taken for `at`. */
  leaving?: ReadonlySet<string>,
): { attrs: Rec; note?: string } {
  // `id` leaves the cell it holds, if any (a move within the grid)
  const cells: Record<string, Cell> = {};
  for (const [k, c] of Object.entries((grid['layoutGridCells'] ?? {}) as Record<string, Cell>))
    cells[k] = { ...c, shapes: (c.shapes ?? []).filter((s) => s !== id) };
  // a layer leaving later gives its cell up when `at` names it (it is then
  // out of the cells until its own move places it)
  const leaves = (s: string) => !!leaving?.has(s);
  const rows = [...((grid['layoutGridRows'] as Rec[] | undefined) ?? [])];
  const cols = ((grid['layoutGridColumns'] as Rec[] | undefined) ?? []).length || 1;
  const maxRows = Math.max(rows.length, Math.min(GRID_MAX_ROWS, Math.floor(GRID_MAX_CELLS / cols)));
  const free = (c: Cell) => (c.shapes ?? []).length === 0;
  const freeFor = (c: Cell) => (c.shapes ?? []).every(leaves);
  const span = (c: Cell, k: 'rowSpan' | 'columnSpan') => Number(c[k] ?? 1);
  const covering = (r: number, col: number) =>
    Object.values(cells).find(
      (c) =>
        c.row <= r &&
        r < c.row + span(c, 'rowSpan') &&
        c.column <= col &&
        col < c.column + span(c, 'columnSpan'),
    );
  const addRow = () => {
    rows.push({ type: 'auto', value: 1 });
    const r = rows.length;
    for (let c = 1; c <= cols; c++) {
      const cid = newId();
      cells[cid] = autoCell(cid, r, c);
    }
  };
  const dropRowsPast = (n: number) => {
    if (rows.length <= n) return;
    rows.length = n;
    for (const [k, c] of Object.entries(cells)) if (c.row > n) delete cells[k];
  };
  // positions held by a layer (a quick test before the full one, for the searches below)
  const held = new Set<string>();
  for (const c of Object.values(cells))
    if (!freeFor(c))
      for (let i = c.row; i < c.row + span(c, 'rowSpan'); i++)
        for (let j = c.column; j < c.column + span(c, 'columnSpan'); j++) held.add(`${i},${j}`);
  const anyHeld = (r: number, c: number, rs: number, cs: number) => {
    for (let i = r; i < r + rs; i++)
      for (let j = c; j < c + cs; j++) if (held.has(`${i},${j}`)) return true;
    return false;
  };
  /** The cell at r / c spanning rs × cs, merged, when its cells are free (rows added as needed). */
  const claim = (r: number, c: number, rs: number, cs: number): Cell | undefined => {
    const last = r + rs - 1;
    if (c + cs - 1 > cols || last > maxRows || anyHeld(r, c, rs, cs)) return undefined;
    const before = rows.length;
    while (rows.length < last) addRow();
    const coveredCells = () => {
      const out: Cell[] = [];
      for (let i = r; i < r + rs; i++)
        for (let j = c; j < c + cs; j++) {
          const cell = covering(i, j);
          if (cell && !out.includes(cell)) out.push(cell);
        }
      return out;
    };
    const inside = (x: Cell) =>
      x.row >= r &&
      x.row + span(x, 'rowSpan') <= r + rs &&
      x.column >= c &&
      x.column + span(x, 'columnSpan') <= c + cs;
    let covered = coveredCells();
    // every cell under the block is free; a free spanning cell it only
    // partly covers (one a layer left, in this write or before) is split
    // into 1 × 1 cells, as the editor frees a span; a named area is not
    const fits =
      !!covering(r, c) &&
      covered.every((x) => freeFor(x)) &&
      covered.every((x) => inside(x) || !x['areaName']);
    if (!fits) {
      dropRowsPast(before);
      return undefined;
    }
    for (const x of covered) {
      if (inside(x)) continue;
      delete cells[x.id];
      for (let i = x.row; i < x.row + span(x, 'rowSpan'); i++)
        for (let j = x.column; j < x.column + span(x, 'columnSpan'); j++) {
          const cid = i === x.row && j === x.column ? x.id : newId();
          cells[cid] = autoCell(cid, i, j);
        }
    }
    covered = coveredCells();
    const head = covering(r, c);
    for (const x of covered) if (x !== head) delete cells[x.id];
    const cell = { ...head!, row: r, column: c, rowSpan: rs, columnSpan: cs, position: 'manual' };
    cells[cell.id] = cell;
    return cell;
  };
  const byRow = (grid['layoutGridDir'] ?? 'row') === 'row';
  /** The first free rs × cs block in the grid's flow order (rows added as needed, within the bound). */
  const firstBlock = (rs: number, cs: number): Cell | undefined => {
    if (cs > cols || rs > maxRows) return undefined;
    // a block starting past the last row is all new rows: no need to look further
    const lastRow = Math.min(rows.length + 1, maxRows - rs + 1);
    let found: Cell | undefined;
    for (let a = 1; !found && a <= (byRow ? lastRow : cols); a++)
      for (let b = 1; !found && b <= (byRow ? cols : lastRow); b++)
        found = byRow ? claim(a, b, rs, cs) : claim(b, a, rs, cs);
    return found;
  };
  const rowsBefore = rows.length;
  let note: string | undefined;
  let found: string | undefined;
  let target: Cell | undefined;
  let rs = 1;
  let cs = 1;
  let spanKept = false;
  if (at?.area !== undefined) {
    target = Object.values(cells).find((c) => c['areaName'] === at.area);
    if (!target) {
      const names = [...new Set(Object.values(cells).map((c) => c['areaName']))].filter(Boolean);
      note = `no grid area "${at.area}" ${names.length ? `(its areas: ${names.join(', ')})` : '(it has no named areas)'}`;
    } else if (!freeFor(target)) {
      note = `area "${at.area}" is taken`;
      target = undefined;
    }
  } else if (at) {
    rs = at.rowSpan ?? 1;
    cs = at.columnSpan ?? 1;
    const { row: r, column: c } = at;
    // refused before any search (a span alone counts from row 1)
    if ((r ?? 1) + rs - 1 > maxRows)
      throw new Error(
        `cell row ${(r ?? 1) + rs - 1} is past row ${maxRows}, the most a grid of ${cols} column${cols === 1 ? '' : 's'} can have (at most ${GRID_MAX_ROWS} rows and ${GRID_MAX_CELLS} cells: a safety bound)`,
      );
    if (c !== undefined && c + cs - 1 > cols)
      note = `column ${c + cs - 1} is past the grid's ${cols} column(s)`;
    else if (r !== undefined && c !== undefined) {
      target = claim(r, c, rs, cs);
      if (!target) note = `cell row ${r} / column ${c} is taken or crosses another cell`;
    } else if (r !== undefined) {
      for (let j = 1; !target && j + cs - 1 <= cols; j++) target = claim(r, j, rs, cs);
      if (target) found = `cell has row ${r} and no column; placed in its first free column`;
      else note = `cell has row ${r} and no column, and row ${r} is full`;
    } else if (c !== undefined) {
      for (let i = 1; !target && i <= rows.length + 1; i++) target = claim(i, c, rs, cs);
      if (target) found = `cell has column ${c} and no row; placed in its first free row`;
      else note = `cell has column ${c} and no row, and column ${c} is full`;
    } else if (rs > 1 || cs > 1) {
      // a span alone: the first place it fits, in the grid's flow order
      target = firstBlock(rs, cs);
    }
  }
  const spans = rs > 1 || cs > 1;
  // what was asked could not be: the span kept in the next free cells it fits
  if (!target && spans) {
    target = firstBlock(rs, cs);
    spanKept = !!target;
  }
  const spanDropped = spans && !target;
  if (!target && preferCell && cells[preferCell] && free(cells[preferCell]!))
    target = cells[preferCell];
  if (!target) {
    const pick = () =>
      sortedCells(grid, cells).find((c) => free(c) && (c.position ?? 'auto') === 'auto');
    target = pick();
    if (!target) {
      addRow();
      target = pick();
    }
  }
  cells[target!.id] = { ...cells[target!.id]!, shapes: [id] };
  const where = `(row ${target!.row}, column ${target!.column})`;
  const said = spanKept
    ? note && `${note}; placed with its ${rs} × ${cs} span in the next free cells ${where}`
    : spanDropped
      ? `${note ? `${note}; ` : ''}no free ${rs} × ${cs} cells: placed in the next free cell ${where}, its span dropped`
      : note
        ? `${note}; placed in the next free cell ${where}`
        : found && `${found} ${where}`;
  return {
    attrs: {
      layoutGridCells: cells,
      ...(rows.length !== rowsBefore ? { layoutGridRows: rows } : {}),
    },
    ...(said ? { note: said } : {}),
  };
}

/**
 * Put `id` in grid `gridId`: at `at`, else `preferCell`, else the first free
 * auto cell (a new row when none is free). What `at` could not be is warned.
 */
export function assignGridCell(
  ctx: PlanContext,
  gridId: Uuid,
  id: Uuid,
  preferCell?: string,
  at?: GridCellPlace,
): void {
  const g = ctx.shape(gridId);
  if (!isGrid(g)) return;
  const cells = (g!['layoutGridCells'] ?? {}) as Record<string, Cell>;
  if (Object.values(cells).some((c) => (c.shapes ?? []).includes(id))) return;
  if (ctx.shape(id)?.['layoutItemAbsolute'] === true) return;
  const r = placeInGrid(g!, id, ctx.newId, at, preferCell, at ? ctx.movedLater() : undefined);
  if (r.note) ctx.warn(`${ctx.describe(id)} in grid ${ctx.describe(gridId)}: ${r.note}`);
  ctx.mod(gridId, r.attrs);
}

/**
 * `id` takes the cell after `after`'s in grid `gridId` (flow order); the
 * layers of the automatic cells from there on move one cell, up to the
 * first free one (a new row when there is none).
 */
export function insertInGrid(ctx: PlanContext, gridId: Uuid, id: Uuid, after: Uuid): void {
  const g = ctx.shape(gridId);
  const from = isGrid(g) ? cellOf(ctx, gridId, after) : undefined;
  if (!from) return assignGridCell(ctx, gridId, id);
  if (ctx.shape(id)?.['layoutItemAbsolute'] === true) return;
  const cells = { ...(g!['layoutGridCells'] as Record<string, Cell>) };
  const rows = [...((g!['layoutGridRows'] as Rec[] | undefined) ?? [])];
  const next = () => {
    const flow = sortedCells(g!, cells);
    return flow
      .slice(flow.findIndex((c) => c.id === from) + 1)
      .filter((c) => (c.position ?? 'auto') === 'auto' && !c['areaName']);
  };
  if (next().every((c) => c.shapes?.length)) {
    const cols = ((g!['layoutGridColumns'] as Rec[] | undefined) ?? []).length || 1;
    rows.push({ type: 'auto', value: 1 });
    for (let c = 1; c <= cols; c++) {
      const cid = ctx.newId();
      cells[cid] = autoCell(cid, rows.length, c);
    }
  }
  let push: string[] = [id];
  for (const c of next()) {
    cells[c.id] = { ...c, shapes: push };
    push = c.shapes ?? [];
    if (!push.length) break;
  }
  ctx.mod(gridId, { layoutGridCells: cells, layoutGridRows: rows });
}

/**
 * `removed` leave the cells of grid `gridId` and `id` takes one (as
 * {@link assignGridCell}): a layer in the place of others, or one moved to
 * another cell.
 */
export function replaceInGrid(
  ctx: PlanContext,
  gridId: Uuid,
  removed: Uuid[],
  id: Uuid,
  preferCell?: string,
  at?: GridCellPlace,
): void {
  freeGridCells(ctx, gridId, removed);
  assignGridCell(ctx, gridId, id, preferCell, at);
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

/** Delete the groups {@link emptyGroupsAfter} found, warned. */
export function dropEmptyGroups(ctx: PlanContext, empty: readonly Uuid[]): void {
  for (const e of empty) {
    if (!ctx.shape(e)) continue;
    ctx.warn(`group ${ctx.describe(e)} was left empty and was deleted (Penpot does the same)`);
    ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: e } as Change);
  }
}

/**
 * Masked groups whose mask (their bottom layer) is in `ids` become plain
 * groups, but for the ones the mask `stays` in. Returns `[group, mask]` pairs.
 */
export function unmaskLosing(
  ctx: PlanContext,
  ids: readonly Uuid[],
  stays: (group: Uuid) => boolean,
): Array<[Uuid, Uuid]> {
  const out: Array<[Uuid, Uuid]> = [];
  for (const id of ids) {
    const p = ctx.parentOf(id);
    if (p?.['maskedGroup'] !== true) continue;
    const group = p.id as Uuid;
    if (ctx.children(group)[0] !== id || stays(group)) continue;
    ctx.mod(group, { maskedGroup: false });
    out.push([group, id]);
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
