/**
 * Shape-tree changes: add-obj, mod-obj, del-obj, mov-objects,
 * reorder-children, reg-objects (and the cheap fix-obj). Spec: the
 * `process-change` methods in Penpot's `files/changes.cljc` and
 * `add-shape` / `delete-shape` in `types/shape_tree.cljc`.
 */
import type {
  AddObjChange,
  DelObjChange,
  ModObjChange,
  MovObjectsChange,
  RegObjectsChange,
  ReorderChildrenChange,
} from '@penpot-tools/penpot-model';
import {
  encodePathData,
  parseSvgPath,
  pathDataToString,
  toCamel,
  type PathSegment,
} from '@penpot-tools/penpot-model';
import { isPenpot221File } from '../client/save-command.ts';
import { writable } from '../clone-file.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { setMaskSelrect, updateBoolShape, updateGroupSelrect } from './geometry.ts';
import { setShapeAttr } from './touched.ts';
import {
  appendAtTheEnd,
  deepEqual,
  getChildrenIds,
  getParentIds,
  inComponentCopy,
  insertAtIndex,
  isFrame,
  ROOT_ID,
  withoutNils,
  type Objects,
  type ShapeRecord,
} from './util.ts';
import type { ApplyContext } from './context.ts';

export interface ContainerRef {
  pageId?: Uuid | null;
  componentId?: Uuid | null;
}

/** Objects map of the change's container (page, or deleted component), or undefined. */
export function containerObjects(file: ReplicaFile, ref: ContainerRef): Objects | undefined {
  if (ref.pageId) {
    return file.data.pagesIndex[ref.pageId]?.objects as Objects | undefined;
  }
  if (ref.componentId) {
    const comp = file.data.components?.[ref.componentId] as Record<string, unknown> | undefined;
    return comp?.['objects'] as Objects | undefined;
  }
  return undefined;
}

function children(shape: ShapeRecord | undefined): Uuid[] {
  return (shape?.['shapes'] as Uuid[] | undefined) ?? [];
}

// --- add-obj ----------------------------------------------------------------

export function applyAddObj(file: ReplicaFile, c: AddObjChange, ctx: ApplyContext): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const pid0 = c.parentId ?? c.frameId;
  const parentId = pid0 && objects[pid0] ? pid0 : ROOT_ID;
  const frameId = c.frameId && objects[c.frameId] ? c.frameId : ROOT_ID;
  const shape = structuredClone(c.obj) as ShapeRecord;
  shape.frameId = frameId;
  shape.parentId = parentId;
  shape.id = c.id;
  if ('content' in shape) shape['content'] = readFormContent(shape.type, shape['content']);
  objects[c.id] = shape;

  const parent = writable(objects, parentId);
  if (!parent) return;
  let list = [...children(parent)];
  if (!list.includes(c.id)) {
    list =
      c.index === null || c.index === undefined
        ? [...list, c.id]
        : insertAtIndex(list, c.index, [c.id]);
  }
  parent['shapes'] = withoutNils(list);
  if (inComponentCopy(parent) && !c.ignoreTouched) delete parent.remoteSynced;
}

// --- mod-obj ----------------------------------------------------------------

export function applyModObj(file: ReplicaFile, c: ModObjChange, ctx: ApplyContext): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const shape = writable(objects, c.id);
  if (!shape) return ctx.skip(c, `shape ${c.id} not found`);
  const v221 = isPenpot221File(file);
  const flipOnly = v221 && mirrorsInPlace(shape, c.operations);
  for (const op of c.operations) {
    switch (op.type) {
      case 'set':
        // Our changes use camelCase attrs; lagged changes from the backend
        // come with Penpot's own kebab-case keyword (`applied-tokens`).
        flagUnparsedPath(shape, toCamel(op.attr), op.val, ctx);
        setShapeAttr(shape, toCamel(op.attr), attrReadForm(shape, toCamel(op.attr), op.val), {
          ignoreTouched: op.ignoreTouched,
          ignoreGeometry: op.ignoreGeometry || (flipOnly && !FLIPS.has(toCamel(op.attr))),
          v221,
        });
        break;
      case 'assign': {
        // Penpot: decode `value` with the shape schema, then one `set` per
        // key whose value differs, with the same flags.
        for (const [k, raw] of Object.entries(op.value)) {
          if (raw === undefined) continue;
          const attr = toCamel(k);
          const v = attrReadForm(shape, attr, raw);
          const cur = shape[attr];
          if ((v ?? null) === null ? (cur ?? null) === null : deepEqual(v, cur)) continue;
          flagUnparsedPath(shape, attr, v, ctx);
          setShapeAttr(shape, attr, v, {
            ignoreTouched: op.ignoreTouched,
            ignoreGeometry: op.ignoreGeometry,
            v221,
          });
        }
        break;
      }
      case 'set-touched': {
        const t = op.touched;
        if (!inComponentCopy(shape) || !t || t.length === 0) delete shape.touched;
        else shape.touched = [...t];
        break;
      }
      case 'set-remote-synced':
        if (!inComponentCopy(shape) || !op.remoteSynced) delete shape.remoteSynced;
        else shape.remoteSynced = true;
        break;
      default:
        ctx.unsupported(`mod-obj operation ${(op as { type: string }).type}`);
    }
  }
}

const FLIPS = new Set(['flipX', 'flipY']);

/**
 * Penpot 2.21 `flip-only-operations`: the `set`s of a copy's layer only mirror
 * it on its own axes (same corners, size and turn), so they override its flip
 * and not its geometry.
 */
function mirrorsInPlace(shape: ShapeRecord, ops: ModObjChange['operations']): boolean {
  const next: Record<string, unknown> = { ...shape };
  let flips = false;
  for (const op of ops) {
    if (op.type !== 'set' || op.ignoreTouched) continue;
    const attr = toCamel(op.attr);
    next[attr] = op.val;
    flips ||= FLIPS.has(attr);
  }
  if (!flips || !inComponentCopy(shape)) return false;
  type Box = { width: number; height: number };
  type Points = Array<{ x: number; y: number }>;
  const [a, b] = [shape.selrect, next['selrect']] as unknown as [Box | null, Box | null];
  const [p, q] = [shape.points, next['points']] as unknown as [Points | null, Points | null];
  if (!a || !b || p?.length !== 4 || q?.length !== 4) return false;
  const close = (x: number, y: number, by = 0.01) => Math.abs(x - y) <= by;
  const turn = (v: unknown) => (((Number(v) || 0) % 360) + 360) % 360;
  return (
    [...FLIPS].some((k) => !!shape[k] !== !!next[k]) &&
    close(a.width, b.width) &&
    close(a.height, b.height) &&
    close(turn(shape.rotation), turn(next['rotation'])) &&
    p.every((x) => q.some((y) => close(x.x, y.x, 0.001) && close(x.y, y.y, 0.001)))
  );
}

/**
 * Penpot parses a path `content` given as an SVG string; arcs and
 * quadratics become curves we do not reproduce, so the replica keeps the
 * string and is flagged approximate (refetched before it is trusted).
 */
function flagUnparsedPath(shape: ShapeRecord, attr: string, val: unknown, ctx: ApplyContext) {
  if (attr !== 'content' || typeof val !== 'string') return;
  if (shape.type !== 'path' && shape.type !== 'bool') return;
  if (!parseSvgPath(val)) ctx.approximate(`path ${String(shape.id)}: SVG content parsed by Penpot`);
}

/**
 * Store path / bool `content` given as segments the way a fresh `get-file`
 * returns it: Penpot keeps binary float32 segments and the read decodes them
 * to its JSON string (`M10.0,10.0L…`). Our changes carry segments; without
 * this the replica held an array where a re-read holds a string, and readers
 * that expect the read form broke (`get_html` after an import with a path).
 * A string is kept as sent (Penpot parses it itself; see flagUnparsedPath).
 */
function readFormContent(type: unknown, v: unknown): unknown {
  if (type !== 'path' && type !== 'bool') return v;
  if (!Array.isArray(v) || !v.every((x) => x && typeof x === 'object' && 'command' in x)) return v;
  return pathDataToString(encodePathData(v as PathSegment[]));
}

function attrReadForm(shape: ShapeRecord, attr: string, v: unknown): unknown {
  return attr === 'content' ? readFormContent(shape.type, v) : v;
}

// --- del-obj ----------------------------------------------------------------

export function applyDelObj(file: ReplicaFile, c: DelObjChange, ctx: ApplyContext): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const target = objects[c.id];
  if (!target) return;
  const parentId = (target.parentId ?? target.frameId) as Uuid | undefined;
  for (const id of [c.id, ...getChildrenIds(objects, c.id)]) delete objects[id];
  const parent = parentId ? writable(objects, parentId) : undefined;
  if (parent) {
    parent['shapes'] = children(parent).filter((id) => id !== c.id);
    if (parent.shapeRef && !c.ignoreTouched) delete parent.remoteSynced;
  }
}

// --- reorder-children -------------------------------------------------------

export function applyReorderChildren(
  file: ReplicaFile,
  c: ReorderChildrenChange,
  ctx: ApplyContext,
): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const parent = objects[c.parentId];
  const old = parent?.['shapes'] as Uuid[] | undefined;
  if (!parent || !old) return;
  if (!c.allowAlteringCopies && inComponentCopy(parent)) {
    return ctx.skip(c, 'parent is inside a component copy (set allowAlteringCopies)');
  }
  const idx = new Map<Uuid, number>();
  c.shapes.forEach((id, i) => {
    if (!idx.has(id)) idx.set(id, i);
  });
  // Stable sort; ids missing from the list sort first (-1).
  const sorted = old
    .map((id, i) => ({ id, i, k: idx.get(id) ?? -1 }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.id);
  writable(objects, c.parentId)!['shapes'] = sorted;
}

// --- mov-objects ------------------------------------------------------------

function invalidTargets(objects: Objects, id: Uuid): Set<Uuid> {
  return new Set([id, ...getChildrenIds(objects, id)]);
}

function componentsNestingLoop(objects: Objects, shapeId: Uuid, parentId: Uuid): boolean {
  const childComponents = new Set(
    [shapeId, ...getChildrenIds(objects, shapeId)]
      .map((id) => objects[id]?.componentId)
      .filter((x): x is Uuid => !!x),
  );
  const parents = [parentId, ...getParentIds(objects, parentId)];
  return parents.some((id) => {
    const cid = objects[id]?.componentId;
    return !!cid && childComponents.has(cid);
  });
}

/** Why Penpot would turn this mov-objects into a no-op, or null when it is valid. */
export function movObjectsInvalidReason(objects: Objects, c: MovObjectsChange): string | null {
  if (c.shapes.length === 0) return 'no shapes';
  if (!objects[c.parentId]) return `target parent ${c.parentId} not found`;
  for (const id of c.shapes) {
    const shape = objects[id];
    if (!shape) return `shape ${id} not found`;
    if (invalidTargets(objects, id).has(c.parentId)) return `cannot move ${id} inside itself`;
    if (componentsNestingLoop(objects, id, c.parentId))
      return `moving ${id} would nest a component in itself`;
    if (!c.allowAlteringCopies) {
      if (inComponentCopy(objects[shape.parentId as Uuid]))
        return `${id} is inside a component copy`;
      if (inComponentCopy(objects[c.parentId])) return 'target parent is inside a component copy';
    }
  }
  return null;
}

function updateFrameId(objects: Objects, frameId: Uuid, id: Uuid): void {
  const obj = writable(objects, id);
  if (!obj) return;
  obj.frameId = frameId;
  if (isFrame(obj)) return;
  for (const child of children(obj)) updateFrameId(objects, frameId, child);
}

export function applyMovObjects(file: ReplicaFile, c: MovObjectsChange, ctx: ApplyContext): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const reason = movObjectsInvalidReason(objects, c);
  if (reason) return ctx.skip(c, reason);
  const parent = writable(objects, c.parentId)!;
  const prevParents = new Map(c.shapes.map((id) => [id, objects[id]!.parentId as Uuid]));

  let index = c.index ?? null;
  if (c.afterShape !== undefined && c.afterShape !== null) {
    const at = children(parent).indexOf(c.afterShape);
    if (at >= 0) index = at + 1;
  }
  const frameId = isFrame(parent) ? (parent.id as Uuid) : (parent.frameId as Uuid);

  // 1. add to the new parent
  const prev = children(parent);
  const next =
    index === null ? appendAtTheEnd(prev, c.shapes) : insertAtIndex(prev, index, c.shapes);
  parent['shapes'] = withoutNils(next);
  // 2. relink
  for (const id of c.shapes) writable(objects, id)!.parentId = c.parentId;
  // 3. remove from old parents (only when it changed)
  for (const id of c.shapes) {
    const pp = prevParents.get(id);
    if (!pp || pp === c.parentId) continue;
    const old = writable(objects, pp);
    if (old && Array.isArray(old['shapes'])) {
      old['shapes'] = (old['shapes'] as Uuid[]).filter((x) => x !== id);
    }
  }
  // 4. frame ids
  for (const id of c.shapes) updateFrameId(objects, frameId, id);
}

// --- reg-objects ------------------------------------------------------------

export function applyRegObjects(file: ReplicaFile, c: RegObjectsChange, ctx: ApplyContext): void {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  const ids: Uuid[] = [];
  const seen = new Set<Uuid>();
  for (const id of c.shapes) {
    for (const cand of [id, ...getParentIds(objects, id)]) {
      const t = objects[cand]?.type;
      if ((t === 'group' || t === 'bool') && !seen.has(cand)) {
        seen.add(cand);
        ids.push(cand);
      }
    }
  }
  // Deepest first, so a parent sees its children already updated.
  const depth = new Map(ids.map((id) => [id, getParentIds(objects, id).length]));
  const ordered = ids
    .map((id, i) => ({ id, i }))
    .sort((a, b) => depth.get(b.id)! - depth.get(a.id)! || a.i - b.i)
    .map((x) => x.id);
  for (const id of ordered) {
    const group = writable(objects, id)!;
    const kids = children(group);
    if (kids.length === 0) continue;
    if (group.type === 'bool') {
      updateBoolShape(group, objects, ctx);
      continue;
    }
    const childShapes = kids.map((k) => objects[k]).filter((x): x is ShapeRecord => !!x);
    if (group.maskedGroup) setMaskSelrect(group, childShapes[0]);
    else updateGroupSelrect(group, childShapes);
  }
}

// --- fix-obj (lagged changes from the editor) --------------------------------

export function applyFixObj(
  file: ReplicaFile,
  c: ContainerRef & { id: Uuid; fix?: string },
  ctx: ApplyContext,
) {
  const objects = containerObjects(file, c);
  if (!objects) return ctx.skip(c, 'container not found');
  if (c.fix && c.fix !== 'broken-children') return ctx.unsupported(`fix-obj ${c.fix}`);
  const shape = writable(objects, c.id);
  if (shape && Array.isArray(shape['shapes'])) {
    shape['shapes'] = (shape['shapes'] as Uuid[]).filter((id) => objects[id] !== undefined);
  }
}
