/**
 * Child order → `add-obj` / `mov-objects` with Penpot's index semantics
 * (`insert-at-index` counts on the list before insertion, which still holds
 * the moved shapes). Moves are minimal: the children already in a longest
 * increasing subsequence of the target order stay put.
 */
import type { Uuid } from '@penpot-tools/penpot-edit';

export function insertAtIndex<T>(list: readonly T[], index: number, items: readonly T[]): T[] {
  const at = Math.max(0, Math.min(index, list.length));
  const set = new Set(items);
  const before = list.slice(0, at).filter((x) => !set.has(x));
  const after = list.slice(at).filter((x) => !set.has(x));
  return [...before, ...items, ...after];
}

/** Indices (into `seq`) of one longest strictly increasing subsequence. */
export function lis(seq: readonly number[]): Set<number> {
  const tails: number[] = [];
  const tailIdx: number[] = [];
  const prev = new Array<number>(seq.length).fill(-1);
  seq.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < v) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = v;
    tailIdx[lo] = i;
    prev[i] = lo > 0 ? tailIdx[lo - 1]! : -1;
  });
  const out = new Set<number>();
  let k = tailIdx[tails.length - 1] ?? -1;
  while (k >= 0) {
    out.add(k);
    k = prev[k]!;
  }
  return out;
}

export type StructOp =
  | { kind: 'add'; id: Uuid; parentId: Uuid; index: number }
  | { kind: 'move'; ids: Uuid[]; parentId: Uuid; index: number };

/**
 * Ops that turn `current` (the parent's list now, updated in place) into
 * `target`. `isNew(id)` = created by this plan; `fromElsewhere(id)` = an
 * existing shape currently under another parent (removed from its old list
 * by `onLeave`).
 */
export function orderOps(
  parentId: Uuid,
  current: Uuid[],
  target: readonly Uuid[],
  isNew: (id: Uuid) => boolean,
  onLeave: (id: Uuid) => void,
): { ops: StructOp[]; list: Uuid[] } {
  let list = [...current];
  const ops: StructOp[] = [];
  const pos = new Map(list.map((id, i) => [id, i]));
  const present = target.filter((id) => pos.has(id));
  const stableIdx = lis(present.map((id) => pos.get(id)!));
  const stable = new Set(present.filter((_, i) => stableIdx.has(i)));
  let prev: Uuid | null = null;
  let batch: Uuid[] = [];
  let batchPrev: Uuid | null = null;
  const indexAfter = (p: Uuid | null) => (p === null ? 0 : list.indexOf(p) + 1);
  const flush = () => {
    if (!batch.length) return;
    const index = indexAfter(batchPrev);
    for (const id of batch) if (!list.includes(id)) onLeave(id);
    list = insertAtIndex(list, index, batch);
    ops.push({ kind: 'move', ids: batch, parentId, index });
    batch = [];
  };
  for (const id of target) {
    if (stable.has(id)) {
      flush();
      prev = id;
      continue;
    }
    if (isNew(id)) {
      flush();
      const index = indexAfter(prev);
      list = insertAtIndex(list, index, [id]);
      ops.push({ kind: 'add', id, parentId, index });
      prev = id;
      continue;
    }
    if (!batch.length) batchPrev = prev;
    batch.push(id);
    prev = id;
  }
  flush();
  return { ops, list };
}

/**
 * Final order of a parent's children: `wanted` (from the markup, Penpot
 * order) with `kept` children (absent from the markup but not deleted)
 * re-inserted after the sibling that preceded them before.
 */
export function mergeKept(
  wanted: readonly Uuid[],
  current: readonly Uuid[],
  kept: ReadonlySet<Uuid>,
): Uuid[] {
  const out = [...wanted];
  current.forEach((id, i) => {
    if (!kept.has(id) || out.includes(id)) return;
    let anchor: Uuid | null = null;
    for (let j = i - 1; j >= 0; j--) {
      if (out.includes(current[j]!)) {
        anchor = current[j]!;
        break;
      }
    }
    out.splice(anchor === null ? 0 : out.indexOf(anchor) + 1, 0, id);
  });
  return out;
}
