import type { ExistingObject } from '../types';

const ROOT = '00000000-0000-0000-0000-000000000000';

/** Gap left between existing content and a new board. */
export const PLACEMENT_GAP = 100;

function boundsOf(o: ExistingObject): { x1: number; y1: number; x2: number; y2: number } | null {
  if (o.points && o.points.length > 0) {
    const xs = o.points.map((p) => p.x);
    const ys = o.points.map((p) => p.y);
    return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
  }
  const r =
    o.selrect ??
    (o.x != null && o.y != null
      ? { x: o.x, y: o.y, width: o.width ?? 0, height: o.height ?? 0 }
      : null);
  if (!r) return null;
  return { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height };
}

/**
 * Where to put a new `width`×`height` board on a page so it neither covers
 * nor is covered by what is there: to the right of all the page's top-level
 * content (children of `parentId`, default the page root), top-aligned with
 * it, `gap` px away. An empty page gives (0, 0).
 *
 * Right of everything is free by construction, so there is no overlap test;
 * the size is accepted for API symmetry and future packing.
 */
export function placeFreeSpot(
  objects: Record<string, ExistingObject> | readonly ExistingObject[],
  _width: number,
  _height: number,
  opts: { parentId?: string; gap?: number } = {},
): { x: number; y: number } {
  const parentId = opts.parentId ?? ROOT;
  const gap = opts.gap ?? PLACEMENT_GAP;
  const list: readonly ExistingObject[] = Array.isArray(objects)
    ? (objects as readonly ExistingObject[])
    : Object.values(objects as Record<string, ExistingObject>);
  const byId = new Map(list.map((o) => [o.id, o]));
  const parent = byId.get(parentId as ExistingObject['id']);
  const children = parent?.shapes
    ? parent.shapes.map((id) => byId.get(id)).filter((o): o is ExistingObject => !!o)
    : list.filter((o) => o.id !== parentId && (o.parentId ?? ROOT) === parentId);
  let x2 = -Infinity;
  let y1 = Infinity;
  for (const c of children) {
    if (c.id === ROOT) continue;
    const b = boundsOf(c);
    if (!b) continue;
    x2 = Math.max(x2, b.x2);
    y1 = Math.min(y1, b.y1);
  }
  if (!Number.isFinite(x2)) {
    if (parentId !== ROOT && parent) {
      const b = boundsOf(parent);
      if (b) return { x: b.x1, y: b.y1 };
    }
    return { x: 0, y: 0 };
  }
  return { x: Math.ceil(x2 + gap), y: Math.floor(y1) };
}

/**
 * The page's top-level content (children of `parentId`, default the page
 * root) that `rect` overlaps.
 */
export function overlapping(
  objects: Record<string, ExistingObject> | readonly ExistingObject[],
  rect: { x: number; y: number; width: number; height: number },
  opts: { parentId?: string } = {},
): ExistingObject[] {
  const parentId = opts.parentId ?? ROOT;
  const list: readonly ExistingObject[] = Array.isArray(objects)
    ? (objects as readonly ExistingObject[])
    : Object.values(objects as Record<string, ExistingObject>);
  return list.filter((o) => {
    if (o.id === ROOT || o.id === parentId || (o.parentId ?? ROOT) !== parentId) return false;
    const b = boundsOf(o);
    return (
      !!b &&
      b.x1 < rect.x + rect.width &&
      rect.x < b.x2 &&
      b.y1 < rect.y + rect.height &&
      rect.y < b.y2
    );
  });
}
