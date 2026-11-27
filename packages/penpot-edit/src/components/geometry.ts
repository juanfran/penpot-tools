/**
 * Moving whole shape records, as Penpot's `gsh/move` does when it places a
 * component copy: selrect, points and x/y through penpot-geom; absolute path
 * content for paths/bools; text `positionData` entries.
 */
import { moveShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import type { Rec, ShapeRecord } from './model.ts';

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
