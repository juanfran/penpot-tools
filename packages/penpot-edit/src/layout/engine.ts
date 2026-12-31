/**
 * The layout post-pass of `executeWrite`: after a plan (and after component
 * sync), re-lay out every flex / grid board the changes affect, and their
 * hugging ancestors, and append the geometry changes the Penpot editor
 * would save for that reflow.
 *
 * Penpot's backend never lays anything out: the editor does it client side
 * after each edit (`:layout/update` → `update-layout-positions` →
 * `apply-wasm-modifiers`, frontend `data/workspace/shape_layout.cljs`,
 * `modifiers.cljs`) and saves the result as plain `mod-obj`s of the
 * transform attributes, with `ignore-touched` (a reflow never overrides a
 * copy). Without this pass a write that changes the size, count, order or
 * sizing of layout children leaves stale positions until someone edits the
 * board in the editor.
 *
 * Which boards: a board whose container attributes or size changed; the
 * layout board (through groups) holding a shape that was added, deleted,
 * moved, reordered, resized, hidden/shown or had its item attributes
 * changed; texts the plan edited are measured first. Changes that touch no
 * layout board are returned as they are without copying the file (fast
 * path).
 */
import { liveObjects, shareFile } from '../clone-file.ts';
import type { Change, ObjOperation } from '@penpot-tools/penpot-model';
import {
  deepEqual,
  getParentIds,
  inComponentCopy,
  ROOT_ID,
  type Objects,
  type ShapeRecord,
} from '../apply/util.ts';
import { PlanBuilder } from '../components/builder.ts';
import { layerPath } from '../diff.ts';
import type { DiffEntry, ReplicaFile, Uuid } from '../types.ts';
import { CONTAINER_ATTRS, GEOMETRY_ATTRS, ITEM_ATTRS, layoutKind } from './props.ts';
import { assignCellPositions, reorderGridChildren } from './grid-cells.ts';
import { LayoutWork, type ReflowOptions, type TextMeasurer } from './reflow.ts';
import type { EditorRenderer } from '../client/editor-renderer.ts';

type Rec = Record<string, unknown>;

/** Attributes the reflow may change; the editor sends exactly these (`transform-attrs`). */
const OUT_ATTRS = [
  'x',
  'y',
  'width',
  'height',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'rotation',
  'flipX',
  'flipY',
  'content',
  'positionData',
] as const;

const TEXT_ATTRS = new Set(['content', 'growType']);

export interface LayoutPassOptions {
  /** Text measurer (penpot-text `measureTexts` bound to the instance). Without it texts resized by the layout lose their position-data (warned). */
  measureText?: TextMeasurer | null;
  maxRounds?: number;
  /**
   * Which editor to lay out as: `wasm` (render-wasm's layout) or `svg` (the
   * CLJS layout of the SVG renderer); texts are measured for it too.
   * `executeWrite` resolves it per write from the client
   * (`PenpotWriteClient.editorRenderer`) when unset; elsewhere the default
   * is `wasm`.
   */
  renderer?: EditorRenderer;
  /**
   * `reflowBoards` only: also measure every auto-width / auto-height text in
   * the boards first, as the editor does when it opens a file (its texts
   * heal their size).
   */
  measureAllTexts?: boolean;
  /**
   * `reflowBoards` with `measureAllTexts`: fixed texts too, and every
   * position-data replaced by a fresh measurement (the `remeasure` op).
   */
  forceTexts?: boolean;
}

export interface ReflowedBoard {
  pageId: Uuid;
  boardId: Uuid;
  /** Layers this board's layout moved or resized. */
  items: Uuid[];
  /** The board itself changed size (hug). */
  hug: boolean;
}

export interface LayoutPassResult {
  /** Input changes followed by the reflow's. */
  changes: Change[];
  /** The reflow's changes only. */
  added: Change[];
  boards: ReflowedBoard[];
  warnings: string[];
}

function objectsOf(file: ReplicaFile, pageId: Uuid | undefined): Objects {
  return ((pageId && file.data.pagesIndex[pageId]?.objects) ?? {}) as Objects;
}

function opAttrs(ops: readonly ObjOperation[]): string[] {
  const out: string[] = [];
  for (const o of ops) {
    if (o.type === 'set') out.push(o.attr);
    else if (o.type === 'assign') out.push(...Object.keys(o.value));
  }
  return out;
}

/** The layout board (through groups) a shape with parent `parentId` sits in, in `objects`. */
function layoutAbove(objects: Objects, parentId: Uuid | undefined): Uuid | undefined {
  let pid = parentId;
  for (let guard = 0; pid && pid !== ROOT_ID && guard < 200; guard++) {
    const p = objects[pid];
    if (!p) return undefined;
    if (p.type === 'group' || p.type === 'bool') {
      pid = p.parentId as Uuid | undefined;
      continue;
    }
    return layoutKind(p) ? pid : undefined;
  }
  return undefined;
}

const relevantMod = (attrs: string[]) =>
  attrs.some(
    (a) =>
      GEOMETRY_ATTRS.has(a) ||
      ITEM_ATTRS.has(a) ||
      CONTAINER_ATTRS.has(a) ||
      TEXT_ATTRS.has(a) ||
      a === 'positionData',
  );

/** Cheap check on the file before the changes: could any of them move a layout? */
export function mayAffectLayout(file: ReplicaFile, changes: readonly Change[]): boolean {
  for (const c of changes as unknown as Rec[]) {
    const objects = objectsOf(file, c['pageId'] as Uuid | undefined);
    switch (c['type']) {
      case 'mod-obj': {
        const attrs = opAttrs(c['operations'] as ObjOperation[]);
        if (!relevantMod(attrs)) break;
        if (attrs.includes('layout')) return true; // a plain board getting one
        const s = objects[c['id'] as Uuid];
        if (!s) return true; // added by an earlier change of the plan: decide on the post state
        if (layoutKind(s) || layoutAbove(objects, s.parentId as Uuid)) return true;
        break;
      }
      case 'add-obj': {
        const obj = c['obj'] as ShapeRecord | undefined;
        if (layoutKind(obj)) return true;
        const pid = c['parentId'] as Uuid | undefined;
        if (!objects[pid as Uuid]) return true; // parent added by the plan
        if (layoutKind(objects[pid as Uuid]) || layoutAbove(objects, pid)) return true;
        break;
      }
      case 'del-obj': {
        const s = objects[c['id'] as Uuid];
        if (s && (layoutAbove(objects, s.parentId as Uuid) || layoutKind(s))) return true;
        break;
      }
      case 'mov-objects': {
        const pid = c['parentId'] as Uuid;
        if (!objects[pid] || layoutKind(objects[pid]) || layoutAbove(objects, pid)) return true;
        for (const id of c['shapes'] as Uuid[]) {
          const s = objects[id];
          if (s && layoutAbove(objects, s.parentId as Uuid)) return true;
        }
        break;
      }
      case 'reorder-children': {
        const pid = c['parentId'] as Uuid;
        if (layoutKind(objects[pid])) return true;
        break;
      }
      default:
        break;
    }
  }
  return false;
}

/** Cheap check: could a change leave a text without position-data (for the measurer)? */
function mayLeaveTextUnmeasured(file: ReplicaFile, changes: readonly Change[]): boolean {
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] === 'add-obj') {
      const obj = c['obj'] as ShapeRecord | undefined;
      if (obj?.type === 'text' && !hasPositionData(obj)) return true;
      continue;
    }
    if (c['type'] !== 'mod-obj') continue;
    const s = objectsOf(file, c['pageId'] as Uuid | undefined)[c['id'] as Uuid];
    if (s && s.type !== 'text') continue;
    for (const o of c['operations'] as ObjOperation[]) {
      if (o.type === 'set' && o.attr === 'positionData' && !Array.isArray(o.val)) return true;
      if (o.type === 'set' && TEXT_ATTRS.has(o.attr) && (!s || !hasPositionData(s))) return true;
    }
  }
  return false;
}

interface Seeds {
  boards: Set<Uuid>;
  items: Set<Uuid>;
  texts: Set<Uuid>;
}

function seedsOf(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
): Map<Uuid, Seeds> {
  const pages = new Map<Uuid, Seeds>();
  const of = (pageId: Uuid) => {
    let s = pages.get(pageId);
    if (!s) pages.set(pageId, (s = { boards: new Set(), items: new Set(), texts: new Set() }));
    return s;
  };
  for (const c of changes as unknown as Rec[]) {
    const pageId = c['pageId'] as Uuid | undefined;
    if (!pageId) continue;
    const before = objectsOf(pre, pageId);
    const after = objectsOf(post, pageId);
    const seeds = of(pageId);
    const parentBoard = (pid: Uuid | undefined) => {
      const b = layoutAbove(after, pid);
      if (b) seeds.boards.add(b);
    };
    switch (c['type']) {
      case 'mod-obj': {
        const id = c['id'] as Uuid;
        const s = after[id];
        if (!s) break;
        const all = opAttrs(c['operations'] as ObjOperation[]);
        if (!relevantMod(all)) break;
        // `content` is geometry for paths / bools only (a text's content is
        // text: it reflows when its measured size changes).
        const geomContent = s.type === 'path' || s.type === 'bool';
        const attrs = all.filter((a) => a !== 'content' || geomContent);
        if (
          layoutKind(s) &&
          attrs.some(
            (a) =>
              CONTAINER_ATTRS.has(a) ||
              GEOMETRY_ATTRS.has(a) ||
              a === 'layoutItemHSizing' ||
              a === 'layoutItemVSizing',
          )
        )
          seeds.boards.add(id);
        // A text edit alone does not reflow: only a size change does (the
        // measurer below resizes auto texts, which then marks the board).
        if (attrs.some((a) => GEOMETRY_ATTRS.has(a) || ITEM_ATTRS.has(a))) seeds.items.add(id);
        // A text the changes left without position-data (edited, re-styled,
        // re-synced, resized): measure it, inside a layout or not.
        if (s.type === 'text' && !hasPositionData(s)) seeds.texts.add(id);
        // An auto-sized text whose box was changed (e.g. a main's size synced
        // onto an overridden copy) snaps back to its content size, as in the
        // editor's layout: measure it.
        if (
          s.type === 'text' &&
          (s['growType'] === 'auto-width' || s['growType'] === 'auto-height') &&
          attrs.some((a) => a === 'width' || a === 'height' || a === 'selrect')
        )
          seeds.texts.add(id);
        break;
      }
      case 'add-obj': {
        const id = c['id'] as Uuid;
        const s = after[id];
        if (!s) break;
        if (layoutKind(s)) seeds.boards.add(id);
        seeds.items.add(id);
        if (s.type === 'text' && !hasPositionData(s)) seeds.texts.add(id);
        break;
      }
      case 'del-obj': {
        const s = before[c['id'] as Uuid];
        if (s) parentBoard(s.parentId as Uuid);
        break;
      }
      case 'mov-objects': {
        parentBoard(c['parentId'] as Uuid);
        const p = after[c['parentId'] as Uuid];
        if (layoutKind(p)) seeds.boards.add(c['parentId'] as Uuid);
        for (const id of c['shapes'] as Uuid[]) {
          const s = before[id];
          if (s) parentBoard(s.parentId as Uuid);
          if (after[id]) seeds.items.add(id);
        }
        break;
      }
      case 'reorder-children': {
        const pid = c['parentId'] as Uuid;
        if (layoutKind(after[pid])) seeds.boards.add(pid);
        break;
      }
      default:
        break;
    }
  }
  return pages;
}

/** Texts measured by the planner (or the MCP's text completion) keep their measurement. */
function hasPositionData(s: ShapeRecord): boolean {
  return Array.isArray(s['positionData']) && (s['positionData'] as unknown[]).length > 0;
}

function sameValue(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  return deepEqual(a, b);
}

/**
 * Re-lay out what `changes` affect (seeds: `seedChanges`, default all of
 * them) on the file as `changes` leave it, and append the reflow.
 */
export async function withLayout(
  file: ReplicaFile,
  changes: readonly Change[],
  opts: LayoutPassOptions = {},
  seedChanges: readonly Change[] = changes,
): Promise<LayoutPassResult> {
  const unchanged = (): LayoutPassResult => ({
    changes: [...changes],
    added: [],
    boards: [],
    warnings: [],
  });
  // `mayAffectLayout` reads the file before the plan; seeds that only exist
  // after earlier changes (sync, an added parent) are caught by its
  // "unknown shape → yes" branches.
  if (seedChanges.length === 0) return unchanged();
  const measuring = !!opts.measureText;
  const preForSeeds = seedChanges === changes ? file : null;
  const skip = (pre: ReplicaFile) =>
    !mayAffectLayout(pre, seedChanges) && !(measuring && mayLeaveTextUnmeasured(pre, seedChanges));
  if (preForSeeds && skip(preForSeeds)) return unchanged();

  const b = new PlanBuilder(file);
  // State before the seed changes (for deletions / moves out of a board).
  const seedStart = changes.length - seedChanges.length;
  b.emit(...changes.slice(0, seedStart));
  const pre = seedStart > 0 ? shareFile(b.scratch) : file;
  if (!preForSeeds && skip(pre)) return unchanged();
  b.emit(...changes.slice(seedStart));
  const post = b.scratch;

  const added: Change[] = [];
  const boards: ReflowedBoard[] = [];
  const warnings: string[] = [];
  const reflowOpts = reflowOptions(opts, file);
  for (const [pageId, seeds] of seedsOf(pre, post, seedChanges)) {
    const objects = liveObjects(objectsOf(post, pageId));
    const work = new LayoutWork(objects, reflowOpts);
    for (const id of seeds.items) work.markItemChanged(id);
    for (const id of seeds.texts) work.queueText(id);
    if (!seeds.boards.size && !seeds.items.size && !seeds.texts.size) continue;
    await work.run(seeds.boards);
    for (const w of work.warnings) if (!warnings.includes(w)) warnings.push(w);

    // changes, in tree order (parents first) like the editor's update-shapes
    const resizedGrids = [...work.laidOut].filter(
      (g) => layoutKind(objects[g]) === 'grid' && work.before.has(g),
    );
    added.push(...changesOf(work, objects, pageId, resizedGrids));
    for (const [boardId, r] of work.boards) {
      const items = [...r.items].filter((i) => work.before.has(i));
      if (!items.length && !r.hug) continue;
      boards.push({ pageId, boardId, items, hug: r.hug });
    }
  }
  if (!added.length) return { ...unchanged(), warnings };
  return { changes: [...changes, ...added], added, boards, warnings };
}

/** The solver's options out of a pass's. */
function reflowOptions(opts: LayoutPassOptions, file: ReplicaFile): ReflowOptions {
  return {
    ...(file.teamId ? { teamId: file.teamId } : {}),
    ...(opts.measureText !== undefined ? { measureText: opts.measureText } : {}),
    ...(opts.maxRounds !== undefined ? { maxRounds: opts.maxRounds } : {}),
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
  };
}

/**
 * Lay out the given boards and every layout board inside them, whatever
 * changed (the editor's `:layout/update` on those ids). Returns the changes,
 * as `withLayout` would append them.
 */
export async function reflowBoards(
  file: ReplicaFile,
  pageId: Uuid,
  boardIds: readonly Uuid[],
  opts: LayoutPassOptions = {},
): Promise<LayoutPassResult> {
  const post = shareFile(file);
  const objects = liveObjects(objectsOf(post, pageId));
  const work = new LayoutWork(objects, reflowOptions(opts, file));
  const seeds: Uuid[] = [];
  const visit = (id: Uuid) => {
    if (layoutKind(objects[id])) seeds.push(id);
    for (const c of (objects[id]?.['shapes'] as Uuid[] | undefined) ?? []) visit(c);
  };
  for (const id of boardIds) {
    visit(id);
    work.markItemChanged(id);
  }
  if (opts.measureAllTexts) {
    const texts = (id: Uuid) => {
      const s = objects[id];
      if (s?.type === 'text' && (opts.forceTexts || s['growType'] !== 'fixed'))
        work.queueText(id, !!opts.forceTexts);
      for (const c of (s?.['shapes'] as Uuid[] | undefined) ?? []) texts(c);
    };
    for (const id of boardIds) texts(id);
  }
  await work.run(seeds);
  const grids = [...work.laidOut].filter((g) => layoutKind(objects[g]) === 'grid');
  const added = changesOf(work, objects, pageId, grids);
  const boards: ReflowedBoard[] = [];
  for (const [boardId, r] of work.boards) {
    const items = [...r.items].filter((i) => work.before.has(i));
    if (items.length || r.hug) boards.push({ pageId, boardId, items, hug: r.hug });
  }
  return { changes: added, added, boards, warnings: [...work.warnings] };
}

/**
 * A copy of `v` without float noise: every number within 1e-9 of a value
 * with 6 decimals is that value (a hugging board 125.99999999999999 wide, the
 * sum of its children and padding, is written 126); other numbers are kept.
 */
export function denoise<T>(v: T): T {
  if (typeof v === 'number') {
    const r = Math.round(v * 1e6) / 1e6 + 0; // (no -0)
    return (Number.isFinite(v) && Math.abs(v - r) < 1e-9 ? r : v) as T;
  }
  if (Array.isArray(v)) return v.map((x) => denoise(x)) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = denoise(x);
    return out as T;
  }
  return v;
}

/**
 * The reflow as changes: one `mod-obj` per moved shape (parents first, the
 * transform attrs that differ, `ignoreTouched`), `reg-objects` for groups,
 * and for the grid boards the editor would re-assign (`grids`) their cell
 * bookkeeping and child order.
 */
function changesOf(
  work: LayoutWork,
  objects: Objects,
  pageId: Uuid,
  grids: readonly Uuid[] = [],
): Change[] {
  const added: Change[] = [];
  const ids = [...work.before.keys()].sort(
    (a, c) => getParentIds(objects, a).length - getParentIds(objects, c).length,
  );
  for (const id of ids) {
    const old = work.before.get(id)!;
    const now = objects[id];
    if (!now) continue;
    // float drift of the reflow (a board 0.005px off): nothing to write
    if (onlyDrift(old, now)) continue;
    const ops: ObjOperation[] = [];
    for (const attr of OUT_ATTRS) {
      if (sameValue(old[attr], now[attr])) continue;
      const v = now[attr];
      ops.push({
        type: 'set',
        attr,
        val: v === undefined ? null : denoise(v),
        ignoreTouched: true,
      } as ObjOperation);
    }
    if (ops.length) added.push({ type: 'mod-obj', pageId, id, operations: ops } as Change);
  }
  const groups = [...work.groups].filter((g) => objects[g]);
  if (groups.length) added.push({ type: 'reg-objects', pageId, shapes: groups } as Change);
  for (const g of grids) {
    const board = objects[g];
    if (!board || inComponentCopy(board)) continue;
    const cells = assignCellPositions(board, objects);
    if (!deepEqual(cells, board['layoutGridCells'] ?? {})) {
      added.push({
        type: 'mod-obj',
        pageId,
        id: g,
        operations: [{ type: 'set', attr: 'layoutGridCells', val: cells, ignoreTouched: true }],
      } as Change);
    }
    const order = reorderGridChildren(board, cells).filter((x) => objects[x]);
    if (!deepEqual(order, board['shapes'])) {
      added.push({
        type: 'reorder-children',
        pageId,
        parentId: g,
        shapes: order,
      } as unknown as Change);
    }
  }
  return added;
}

/** One diff entry per reflowed board: "reflowed N layers". */
export function layoutDiff(post: ReplicaFile, boards: readonly ReflowedBoard[]): DiffEntry[] {
  const out: DiffEntry[] = [];
  const seen = new Set<string>();
  for (const r of boards) {
    const key = `${r.pageId}/${r.boardId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const objects = objectsOf(post, r.pageId);
    const attrs: string[] = [];
    if (r.items.length)
      attrs.push(`reflowed ${r.items.length} layer${r.items.length === 1 ? '' : 's'}`);
    if (r.hug) attrs.push('resized to fit its content');
    out.push({
      kind: 'modified',
      id: r.boardId,
      name: String(objects[r.boardId]?.name ?? r.boardId),
      path: objects[r.boardId] ? layerPath(objects, r.boardId) : '',
      attrs,
    });
  }
  return out;
}

/** px a reflowed layer may move or resize by without being written (float drift). */
const DRIFT = 0.01;

/** The reflow moved / resized a layer by float drift only (< 0.01px). */
export function onlyDrift(before: Rec, after: Rec): boolean {
  return OUT_ATTRS.every((a) => closeValue(before[a], after[a], DRIFT));
}

function closeValue(a: unknown, b: unknown, tol = 1e-3): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < tol;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => closeValue(x, b[i], tol));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Rec);
    const kb = Object.keys(b as Rec);
    const keys = new Set([...ka, ...kb]);
    for (const k of keys) if (!closeValue((a as Rec)[k], (b as Rec)[k], tol)) return false;
    return true;
  }
  return a === b;
}

export interface PruneResult {
  changes: Change[];
  /** Engine changes kept (pruned copies of the originals). */
  engine: Change[];
  /** Final state after `changes`. */
  post: ReplicaFile;
}

/**
 * Drop the attribute sets the engine (layout pass, component sync) added
 * whose net effect is nothing: the attribute ends where it started (e.g. a
 * sync gives a hugging copy its main's width and the reflow hugs it back).
 * Attributes the plan itself sets are never touched.
 */
export function pruneNoopChanges(
  file: ReplicaFile,
  changes: readonly Change[],
  engine: ReadonlySet<Change>,
  apply: (f: ReplicaFile, cs: readonly Change[]) => void,
): PruneResult {
  const post = shareFile(file);
  apply(post, changes);
  const planned = new Set<string>();
  // Shapes the plan adds under an id that already existed (a swap keeps the
  // old copy's id): their stored values are the new shape's, so an engine
  // change back to the old value is a real change, not a net no-op.
  const recreated = new Set<string>();
  for (const c of changes as unknown as Rec[]) {
    if (engine.has(c as unknown as Change)) continue;
    if (c['type'] === 'add-obj') recreated.add(String(c['id']));
    if (c['type'] !== 'mod-obj') continue;
    for (const a of opAttrs(c['operations'] as ObjOperation[]))
      planned.add(`${String(c['id'])}|${a}`);
  }
  const out: Change[] = [];
  const kept: Change[] = [];
  for (const c of changes) {
    if (!engine.has(c)) {
      out.push(c);
      continue;
    }
    const r = c as unknown as Rec;
    if (r['type'] !== 'mod-obj') {
      out.push(c);
      kept.push(c);
      continue;
    }
    const pageId = r['pageId'] as Uuid;
    const id = r['id'] as Uuid;
    const before = objectsOf(file, pageId)[id];
    const after = objectsOf(post, pageId)[id];
    const ops = (r['operations'] as ObjOperation[]).filter((o) => {
      if (!before || !after || o.type !== 'set' || recreated.has(id)) return true;
      if (planned.has(`${id}|${o.attr}`)) return true;
      return !closeValue(before[o.attr], after[o.attr]);
    });
    if (!ops.length) continue;
    const next =
      ops.length === (r['operations'] as unknown[]).length
        ? c
        : ({ ...r, operations: ops } as unknown as Change);
    out.push(next);
    kept.push(next);
  }
  return { changes: out, engine: kept, post };
}

/** Boards whose reflow left a real change (items moved, own size changed). */
export function effectiveBoards(
  pre: ReplicaFile,
  post: ReplicaFile,
  boards: readonly ReflowedBoard[],
): ReflowedBoard[] {
  const moved = (pageId: Uuid, id: Uuid) => {
    const a = objectsOf(pre, pageId)[id];
    const b = objectsOf(post, pageId)[id];
    return !a || !b || !closeValue(a['selrect'], b['selrect']);
  };
  const out: ReflowedBoard[] = [];
  for (const r of boards) {
    const items = r.items.filter((i) => moved(r.pageId, i));
    const a = objectsOf(pre, r.pageId)[r.boardId]?.['selrect'] as unknown as Rec | undefined;
    const b = objectsOf(post, r.pageId)[r.boardId]?.['selrect'] as unknown as Rec | undefined;
    const hug =
      r.hug &&
      !!a &&
      !!b &&
      (Math.abs(Number(a['width']) - Number(b['width'])) > 0.01 ||
        Math.abs(Number(a['height']) - Number(b['height'])) > 0.01);
    if (items.length || hug) out.push({ ...r, items, hug });
  }
  return out;
}
