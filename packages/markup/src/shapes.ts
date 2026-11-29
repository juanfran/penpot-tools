/** Small helpers over Penpot shapes and page objects (JSON form, camelCase). */
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';

export type Rec = Record<string, unknown>;
export type ShapeRec = Rec & {
  id: Uuid;
  type: string;
  name?: string;
  parentId?: Uuid;
  frameId?: Uuid;
  shapes?: Uuid[];
};
export type Objects = Record<string, ShapeRec>;

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000' as Uuid;

export function pageObjects(file: ReplicaFile, pageId: Uuid): Objects {
  const page = file.data.pagesIndex[pageId];
  if (!page) throw new Error(`page ${pageId} not found in file ${file.id}`);
  return page.objects as unknown as Objects;
}

/** The self-parented root frame of a page. */
export function rootIdOf(objects: Objects): Uuid {
  if (objects[ZERO_UUID]) return ZERO_UUID;
  for (const s of Object.values(objects)) if (s.parentId === s.id) return s.id;
  throw new Error('page has no root frame');
}

export function childrenOf(objects: Objects, id: Uuid): Uuid[] {
  return ((objects[id]?.shapes as Uuid[] | undefined) ?? []).filter((c) => objects[c]);
}

export function layoutOf(shape: ShapeRec | undefined): 'flex' | 'grid' | null {
  if (!shape || shape.type !== 'frame') return null;
  const l = (shape['layout'] ?? shape['layoutType']) as string | undefined;
  return l === 'flex' || l === 'grid' ? l : null;
}

export function isReverseFlex(shape: ShapeRec | undefined): boolean {
  const d = shape?.['layoutFlexDir'];
  return d === 'row-reverse' || d === 'column-reverse';
}

export function isRowFlex(shape: ShapeRec | undefined): boolean {
  const d = shape?.['layoutFlexDir'];
  return d === undefined || d === null || d === 'row' || d === 'row-reverse';
}

/**
 * Whether the DOM order of a container's children is the reverse of its
 * `shapes` list (Penpot stores flex children back-to-front, the converter
 * renders `row`/`column` children reversed).
 */
export function domIsReversed(shape: ShapeRec | undefined): boolean {
  return layoutOf(shape) === 'flex' && !isReverseFlex(shape);
}

export function descendants(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<Uuid>([id]);
  const walk = (pid: Uuid) => {
    for (const c of childrenOf(objects, pid)) {
      if (seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      walk(c);
    }
  };
  walk(id);
  return out;
}

export function ancestors(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<Uuid>([id]);
  let cur = objects[id];
  while (cur) {
    const pid = cur.parentId;
    if (!pid || seen.has(pid)) break;
    out.push(pid);
    seen.add(pid);
    cur = objects[pid];
    if (cur && cur.parentId === cur.id) break;
  }
  return out;
}

/** Box (x, y, width, height) from a stored shape, selrect first for path/bool. */
export function boxOf(shape: ShapeRec): { x: number; y: number; width: number; height: number } {
  const r = shape['selrect'] as { x: number; y: number; width: number; height: number } | undefined;
  if (r && (shape.type === 'path' || shape.type === 'bool' || shape['x'] == null)) {
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  return {
    x: (shape['x'] as number | undefined) ?? r?.x ?? 0,
    y: (shape['y'] as number | undefined) ?? r?.y ?? 0,
    width: (shape['width'] as number | undefined) ?? r?.width ?? 0,
    height: (shape['height'] as number | undefined) ?? r?.height ?? 0,
  };
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  if (typeof a !== typeof b || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ao = a as Rec;
  const bo = b as Rec;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) {
    if (!deepEqual(ao[k], bo[k])) return false;
  }
  return true;
}

export function frameIdFor(objects: Objects, parentId: Uuid): Uuid {
  const p = objects[parentId];
  if (!p) return parentId;
  if (p.type === 'frame') return p.id;
  return (p.frameId as Uuid | undefined) ?? rootIdOf(objects);
}
