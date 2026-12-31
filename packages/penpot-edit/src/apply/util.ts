/**
 * Small collection helpers that mirror the list semantics Penpot's change
 * processor relies on. Re-implemented from the behaviour described in
 * Penpot's `app.common.data` (`insert-at-index`, `without-obj`) and
 * `app.common.files.helpers` (`append-at-the-end`, `get-children-ids`).
 */
import type { ObjOperation } from '@penpot-tools/penpot-model';
import type { Shape, Uuid } from '../types.ts';

export const ROOT_ID = '00000000-0000-0000-0000-000000000000' as Uuid;

/** Loose record view of a shape: the replica holds JSON, any key may be present. */
export type ShapeRecord = Shape & Record<string, unknown>;
export type Objects = Record<string, ShapeRecord>;

/**
 * Penpot `insert-at-index`: split the list at `index` (counted on the list as
 * it is *before* the insertion, so it still contains the elements being
 * inserted), drop the inserted elements from both halves and put them in
 * between. A negative index behaves like 0, an index past the end appends.
 *
 * Consequence: moving an element that is already in the list to a higher
 * index lands it at `index - 1`.
 */
export function insertAtIndex<T>(list: readonly T[], index: number, items: readonly T[]): T[] {
  const at = Math.max(0, Math.min(index, list.length));
  const set = new Set(items);
  const before = list.slice(0, at).filter((x) => !set.has(x));
  const after = list.slice(at).filter((x) => !set.has(x));
  return [...before, ...items, ...after];
}

/**
 * The `index` to pass to {@link insertAtIndex} so that `item` (currently at
 * `current` in the list, or -1 when absent) ends at position `target`.
 */
export function indexToLandAt(current: number, target: number): number {
  if (current >= 0 && target > current) return target + 1;
  return target;
}

/** Penpot `append-at-the-end`: append only the ids not already present. */
export function appendAtTheEnd<T>(list: readonly T[], items: readonly T[]): T[] {
  const out = [...list];
  for (const item of items) if (!out.includes(item)) out.push(item);
  return out;
}

/** The attributes a `mod-obj`'s `set` / `assign` operations write. */
export function opAttrs(ops: readonly ObjOperation[]): string[] {
  return ops.flatMap((o) =>
    o.type === 'set' ? [o.attr] : o.type === 'assign' ? Object.keys(o.value) : [],
  );
}

/** Two decimals, for sizes in warnings. */
export const round2 = (n: number) => Math.round(n * 100) / 100;

export function withoutNils<T>(list: readonly (T | null | undefined)[]): T[] {
  return list.filter((x): x is T => x !== null && x !== undefined);
}

/** All descendant ids of `id` (not including it), depth-first, guarding cycles. */
export function getChildrenIds(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<string>([id]);
  const walk = (pid: Uuid) => {
    const shapes = (objects[pid]?.['shapes'] as Uuid[] | undefined) ?? [];
    for (const child of shapes) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      walk(child);
    }
  };
  walk(id);
  return out;
}

/** Ids of the ancestors of `id`, nearest first, ending at the root (included). */
export function getParentIds(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<string>([id]);
  let cur = objects[id];
  while (cur) {
    const pid = cur.parentId as Uuid | undefined;
    if (!pid || seen.has(pid)) break;
    out.push(pid);
    seen.add(pid);
    if (pid === ROOT_ID) break;
    cur = objects[pid];
  }
  return out;
}

export function childIds(shape: ShapeRecord | undefined): Uuid[] {
  return (shape?.['shapes'] as Uuid[] | undefined) ?? [];
}

export function isFrame(shape: ShapeRecord | undefined): boolean {
  return shape?.type === 'frame';
}

/** Penpot `in-component-copy?`: the shape points at a main through `shapeRef`. */
export function inComponentCopy(shape: ShapeRecord | undefined): boolean {
  return shape?.shapeRef !== undefined && shape?.shapeRef !== null;
}

/** Deep structural equality for JSON values (key order ignored). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') {
    return typeof a === 'number' && Number.isNaN(a) && Number.isNaN(b as number);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    return a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

/** Null equals undefined, otherwise JSON equality: the key order counts. */
export function sameValue(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

/** Deep equality with numbers within `tol`; null, undefined and missing are the same. */
export function closeValue(a: unknown, b: unknown, tol: number): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < tol;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => closeValue(x, b[i], tol));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    const keys = new Set([...ka, ...kb]);
    for (const k of keys)
      if (!closeValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol))
        return false;
    return true;
  }
  return a === b;
}
