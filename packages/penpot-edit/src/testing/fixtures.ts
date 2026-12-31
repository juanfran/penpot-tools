/**
 * Tiny builders for replica files and shapes, for tests (ours and other
 * packages'). Shapes carry the geometry Penpot validates (selrect, points,
 * transforms) so the same objects can be sent to a real backend.
 */
import { randomUUID } from 'node:crypto';
import { makeRootFrame } from '../apply/library.ts';
import { ROOT_ID } from '../apply/util.ts';
import { cloneFile } from '../clone-file.ts';
import type { Change } from '@penpot-tools/penpot-model';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';

export { ROOT_ID };

export function uuid(): Uuid {
  return randomUUID() as Uuid;
}

/** A plan that only carries `changes`. */
export const barePlan = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});

export interface BoxOpts {
  id?: Uuid;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  parentId?: Uuid;
  frameId?: Uuid;
  [extra: string]: unknown;
}

export function geometry(x: number, y: number, w: number, h: number) {
  return {
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    selrect: { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h },
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

export function box(type: string, opts: BoxOpts, extra: Record<string, unknown>): Shape {
  const { id, name, x = 0, y = 0, width = 100, height = 100, parentId, frameId, ...rest } = opts;
  return {
    id: id ?? uuid(),
    name: name ?? type,
    type,
    ...geometry(x, y, width, height),
    parentId: parentId ?? ROOT_ID,
    frameId: frameId ?? ROOT_ID,
    ...extra,
    ...rest,
  } as unknown as Shape;
}

export function rect(opts: BoxOpts = {}): Shape {
  return box('rect', opts, {
    fills: [{ fillColor: '#B1B2B5', fillOpacity: 1 }],
    strokes: [],
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    proportion: 1,
    proportionLock: false,
  });
}

export function frame(opts: BoxOpts = {}): Shape {
  return box('frame', opts, {
    fills: [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
    strokes: [],
    shapes: [],
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    proportion: 1,
    proportionLock: false,
    hideFillOnExport: false,
  });
}

export function group(opts: BoxOpts = {}): Shape {
  return box('group', opts, {
    shapes: [],
    fills: [],
    strokes: [],
    proportion: 1,
    proportionLock: false,
  });
}

export interface FileOpts {
  id?: Uuid;
  pageId?: Uuid;
  revn?: number;
}

/** A file with one empty page (`pageId`). */
export function makeFile(opts: FileOpts = {}): ReplicaFile & { pageId: Uuid } {
  const pageId = opts.pageId ?? uuid();
  return {
    id: opts.id ?? uuid(),
    name: 'test',
    revn: opts.revn ?? 0,
    vern: 0,
    features: [],
    data: {
      pages: [pageId],
      pagesIndex: {
        [pageId]: { id: pageId, name: 'Page 1', objects: { [ROOT_ID]: makeRootFrame() } },
      } as never,
    },
    tokens: null,
    pageId,
  };
}

/** Put `shapes` straight into the page (parents first), wiring parent `shapes` lists. */
export function seed(file: ReplicaFile, pageId: Uuid, shapes: Shape[]): void {
  const objects = objectsOf(file, pageId);
  for (const s of shapes) {
    objects[s.id] = structuredClone(s) as unknown as Record<string, unknown>;
    const parent = objects[s.parentId];
    if (parent && parent['id'] !== s.id) {
      const list = (parent['shapes'] as string[] | undefined) ?? [];
      if (!list.includes(s.id)) parent['shapes'] = [...list, s.id];
    }
  }
}

/** The page's layers, for a test to read or write on: ones a plan left shared are copied. */
export function objectsOf(
  file: ReplicaFile,
  pageId: Uuid,
): Record<string, Record<string, unknown>> {
  const objects = file.data.pagesIndex[pageId]!.objects as unknown as Record<
    string,
    Record<string, unknown>
  >;
  for (const [id, o] of Object.entries(objects)) if (Object.isFrozen(o)) objects[id] = cloneFile(o);
  return objects;
}
