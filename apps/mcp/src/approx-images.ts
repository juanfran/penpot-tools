/**
 * Images and caveats for the converter (APPROXIMATE) preview.
 *
 * The preview page loads what the converter's HTML names, without the
 * token, and Penpot answers `/assets/by-file-media-id/<id>` 404 to an
 * anonymous request: every image fill, image layer and image inside a mask
 * came out empty. So the images under the drawn layers are fetched here with
 * the token and the page is served those bytes for their URLs (capped; an
 * image left out is said in the caption). Not `data:` URLs: the converter's
 * inline styles split on `;`.
 *
 * `approximateCaveats` lists what this preview does not draw as Penpot
 * does, for the layers drawn, so an agent does not read a blank area as an
 * empty layer.
 */
import type { Shape } from '@penpot-tools/converter/types';
import { fetchMediaBytes } from './penpot-api.ts';

type Objects = Record<string, Shape>;

/** One image at most this big is inlined, and this much in all. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_IMAGES = 200;
const CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 20_000;

function childIds(s: Shape): string[] {
  return 'shapes' in s && Array.isArray(s.shapes) ? s.shapes : [];
}

/** The layers under `rootIds` (themselves included), or every layer of the page. */
export function layersUnder(objects: Objects, rootIds?: readonly string[]): Shape[] {
  if (!rootIds?.length) return Object.values(objects);
  const out: Shape[] = [];
  const seen = new Set<string>();
  const stack = [...rootIds];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const s = objects[id];
    if (!s) continue;
    out.push(s);
    for (const c of childIds(s)) stack.push(c);
  }
  return out;
}

/** Ids of the file media objects `shapes` paint: image layers, image fills and strokes. */
export function imageIdsOf(shapes: readonly Shape[]): string[] {
  const ids = new Set<string>();
  for (const s of shapes) {
    if (s.type === 'image' && s.metadata?.id) ids.add(s.metadata.id);
    for (const f of s.fills ?? []) if (f.fillImage?.id) ids.add(f.fillImage.id);
    for (const st of s.strokes ?? []) if (st.strokeImage?.id) ids.add(st.strokeImage.id);
  }
  return [...ids];
}

export interface InlinedImages {
  /** Media id → its bytes. */
  bytes: Map<string, { body: Buffer; contentType: string }>;
  /** Images not inlined (left as Penpot URLs, which the preview cannot load), and why. */
  missing: Array<{ id: string; why: string }>;
}

/** Fetch `ids` with the token (see the module doc for the caps). */
export async function inlineImages(token: string, ids: readonly string[]): Promise<InlinedImages> {
  const bytes: InlinedImages['bytes'] = new Map();
  const missing: InlinedImages['missing'] = [];
  const queue = ids.slice(0, MAX_IMAGES);
  for (const id of ids.slice(MAX_IMAGES)) missing.push({ id, why: `over ${MAX_IMAGES} images` });
  let total = 0;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const got = await fetchMediaBytes(
        token,
        id,
        MAX_IMAGE_BYTES,
        AbortSignal.timeout(FETCH_TIMEOUT_MS),
      );
      if ('tooBig' in got) {
        missing.push({ id, why: `${Math.round(got.tooBig / 1024)} KB, over the preview's cap` });
      } else if ('errorText' in got) {
        missing.push({ id, why: got.errorText });
      } else if (!got.mimeType.startsWith('image/')) {
        missing.push({ id, why: `not an image (${got.mimeType || 'unknown type'})` });
      } else if (total + got.buffer.length > MAX_TOTAL_BYTES) {
        missing.push({ id, why: `over the preview's ${MAX_TOTAL_BYTES / 1024 / 1024} MB in all` });
      } else {
        total += got.buffer.length;
        bytes.set(id, { body: got.buffer, contentType: got.mimeType });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return { bytes, missing };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whether Penpot would use the mask's alpha, which the preview does not (it clips to the outline). */
function alphaMask(mask: Shape): boolean {
  if (mask.type === 'image' || mask.type === 'text') return true;
  if ((mask.opacity ?? 1) < 1) return true;
  return (mask.fills ?? []).some(
    (f) => !!f.fillImage || !!f.fillColorGradient || (f.fillOpacity ?? 1) < 1,
  );
}

/**
 * What the preview may miss or draw differently for `shapes`, for the
 * caption: images it could not load, masks it draws as their outline.
 * Empty when nothing applies.
 */
export function approximateCaveats(
  objects: Objects,
  shapes: readonly Shape[],
  images: InlinedImages,
): string[] {
  const out: string[] = [];
  if (images.missing.length) {
    const first = images.missing[0]!;
    out.push(
      `${plural(images.missing.length, 'image')} not drawn (blank where Penpot shows ${images.missing.length === 1 ? 'it' : 'them'}): ${first.why}${images.missing.length > 1 ? ', …' : ''}`,
    );
  }
  let masks = 0;
  for (const s of shapes) {
    if (!s.maskedGroup) continue;
    const mask = objects[childIds(s)[0] ?? ''];
    if (mask && alphaMask(mask)) masks++;
  }
  if (masks)
    out.push(
      `${plural(masks, 'mask')} with an image, gradient, text or translucent mask layer drawn as the mask's outline (Penpot uses its alpha)`,
    );
  return out;
}
