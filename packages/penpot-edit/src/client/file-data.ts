/**
 * Guard on what `get-file` decoded to. Penpot stores file data in encodings
 * a client may be sent (`fdata/pointer-map` fragments, `fdata/objects-map`
 * objects); penpot-model decodes the ones it knows (`penpot/objects-map/v2`)
 * to plain data. Anything still encoded where a page, a page's objects or a
 * shape belongs would read as an empty page (zero layers, zero matches), so
 * it is refused here instead.
 */
import { TaggedValue } from '@penpot-tools/penpot-model';
import { PenpotUndecodedDataError } from './errors.ts';

/** What `v` is instead of a plain object, or undefined when it is one. */
function notPlain(v: unknown): string | undefined {
  if (v instanceof TaggedValue) return v.tag;
  if (v === null || typeof v !== 'object') return typeof v;
  if (v instanceof Map) return 'map';
  if (Array.isArray(v)) return 'array';
  return undefined;
}

/** Throws {@link PenpotUndecodedDataError} on the first container left encoded. */
export function assertDecodedFileData(fileId: string, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value instanceof TaggedValue) throw new PenpotUndecodedDataError(fileId, key, value.tag);
  }
  const pages = data['pagesIndex'];
  if (pages === undefined || pages === null) return;
  const bad = notPlain(pages);
  if (bad) throw new PenpotUndecodedDataError(fileId, 'pagesIndex', bad);
  for (const [pageId, page] of Object.entries(pages as Record<string, unknown>)) {
    const pageBad = notPlain(page);
    if (pageBad) throw new PenpotUndecodedDataError(fileId, `pagesIndex.${pageId}`, pageBad);
    const objects = (page as { objects?: unknown }).objects;
    if (objects === undefined) continue;
    const path = `pagesIndex.${pageId}.objects`;
    const objectsBad = notPlain(objects);
    if (objectsBad) throw new PenpotUndecodedDataError(fileId, path, objectsBad);
    for (const [id, shape] of Object.entries(objects as Record<string, unknown>)) {
      const shapeBad = notPlain(shape);
      if (shapeBad) throw new PenpotUndecodedDataError(fileId, `${path}.${id}`, shapeBad);
    }
  }
}
