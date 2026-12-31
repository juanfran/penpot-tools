/**
 * Moving whole shape records, as Penpot's `gsh/move` does when it places a
 * component copy: selrect, points and x/y through penpot-geom; absolute path
 * content for paths/bools; text `positionData` entries.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { moveShape, translate, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { deepEqual, getChildrenIds, getParentIds } from '../apply/util.ts';
import { GeometryEdit, type GeometryHost } from '../ops/geometry.ts';
import type { Uuid } from '../types.ts';
import type { PlanBuilder } from './builder.ts';
import { childIds, ComponentError, type Rec, type ShapeRecord } from './model.ts';

/** The engine's {@link GeometryEdit} working on a component plan (no second copy of the file). */
function builderHost(b: PlanBuilder, pageId: Uuid): GeometryHost {
  return {
    pageId,
    v221: b.v221,
    shape: (id) => b.shape(pageId, id),
    need: (id) => {
      const s = b.shape(pageId, id);
      if (!s) throw new ComponentError(`shape ${id} not found`);
      return s;
    },
    children: (id) => [...childIds(b.shape(pageId, id))],
    ancestors: (id) => getParentIds(b.objects(pageId), id),
    warn: (msg) => b.warn(msg),
    describe: (id) => `"${String(b.shape(pageId, id)?.name ?? id)}"`,
    emit: (...changes: Change[]) => b.emit(...changes),
  };
}

/** Move `id` and its subtree by (dx, dy); path content moves too, a text's does not change. */
export function moveSubtree(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  dx: number,
  dy: number,
  opts: { ignoreTouched?: boolean } = {},
): void {
  for (const sid of [id, ...getChildrenIds(b.objects(pageId), id)]) {
    const s = b.shape(pageId, sid)!;
    const m = movedShape(s, dx, dy);
    const patch: Rec = {};
    for (const k of ['selrect', 'points', 'x', 'y', 'content', 'positionData']) {
      if (m[k] !== undefined && (k !== 'content' || s.type === 'path' || s.type === 'bool'))
        patch[k] = m[k];
    }
    b.setAttrs(pageId, sid, patch, opts);
  }
}

/**
 * Resize a shape of a component plan as Penpot's handles do: its children
 * follow their constraints (scale, left/right, center…; flex / grid items
 * are laid out again by the layout pass), groups scale their content.
 * Written without `ignoreTouched`, so on a copy the backend marks the
 * geometry override.
 */
export function resizeWithConstraints(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  width: number,
  height: number,
): void {
  const geo = new GeometryEdit(builderHost(b, pageId));
  geo.resize(id, width, height, 'top-left');
  geo.commit();
}

/**
 * Make `id` follow its parent's change from `oldParent` to `newParent`
 * (constraints, Penpot `generate-follow-parent`), then move it (and its
 * subtree) by `delta(followed)` if given. Written with `ignoreTouched`: the
 * sync's own bookkeeping, not an override. `subtree: false` changes `id`
 * alone (a kept geometry override whose children the sync visits next).
 */
export function followParent(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  oldParent: ShapeRecord,
  newParent: ShapeRecord,
  opts: { subtree: boolean; delta?: (followed: ShapeRecord) => { x: number; y: number } },
): void {
  const unchanged =
    deepEqual(oldParent.selrect ?? null, newParent.selrect ?? null) &&
    deepEqual(oldParent.transform ?? null, newParent.transform ?? null);
  if (unchanged && !opts.delta) return;
  const host = builderHost(b, pageId);
  const geo = new GeometryEdit({
    ...host,
    // A text resized here is measured again by the layout pass: not news.
    warn: () => {},
    emit: (...changes: Change[]) =>
      host.emit(
        ...changes.map((c) =>
          c.type === 'mod-obj'
            ? ({
                ...c,
                operations: c.operations.map((o) =>
                  o.type === 'set'
                    ? { type: 'set', attr: o.attr, val: o.val, ignoreTouched: true }
                    : o,
                ),
              } as Change)
            : c,
        ),
      ),
  });
  if (!unchanged) geo.followParent(id, oldParent, newParent, opts.subtree);
  if (opts.delta) {
    const d = opts.delta(geo.current(id));
    if (Math.abs(d.x) > 1e-9 || Math.abs(d.y) > 1e-9) geo.transformTree(id, translate(d.x, d.y));
  }
  geo.commit();
}

/** Return `shape` moved by (dx, dy) (a new object; `shape` is not mutated). */
export function movedShape(shape: ShapeRecord, dx: number, dy: number): ShapeRecord {
  const out = structuredClone(shape);
  if (dx === 0 && dy === 0) return out;
  if (out.selrect) {
    const patch = moveShape(out as unknown as StoredGeometry, dx, dy);
    Object.assign(out, patch);
  }
  const pd = out['positionData'];
  if (Array.isArray(pd)) {
    out['positionData'] = pd.map((e: Rec) => ({
      ...e,
      ...(typeof e['x'] === 'number' ? { x: (e['x'] as number) + dx } : {}),
      ...(typeof e['y'] === 'number' ? { y: (e['y'] as number) + dy } : {}),
    }));
  }
  return out;
}

export function selrectXY(shape: ShapeRecord | undefined): { x: number; y: number } {
  const sr = shape?.selrect as unknown as { x?: number; y?: number } | undefined;
  return {
    x: sr?.x ?? (shape?.x as number | undefined) ?? 0,
    y: sr?.y ?? (shape?.y as number | undefined) ?? 0,
  };
}

/** Bounding box of the shapes' `points` (Penpot `shapes->rect`). */
export function boundsOf(shapes: ShapeRecord[]): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  for (const s of shapes) {
    const pts = (s.points as Array<{ x: number; y: number }> | undefined) ?? [];
    const list = pts.length
      ? pts
      : [
          { x: s.x as number, y: s.y as number },
          { x: (s.x as number) + (s.width as number), y: (s.y as number) + (s.height as number) },
        ];
    for (const p of list) {
      minx = Math.min(minx, p.x);
      miny = Math.min(miny, p.y);
      maxx = Math.max(maxx, p.x);
      maxy = Math.max(maxy, p.y);
    }
  }
  if (!Number.isFinite(minx)) return { x: 0, y: 0, width: 0.01, height: 0.01 };
  return { x: minx, y: miny, width: maxx - minx, height: maxy - miny };
}
