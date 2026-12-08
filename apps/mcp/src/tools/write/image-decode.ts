/**
 * Decodes images the way a browser does, before any is uploaded: a file
 * whose bytes start like a PNG but hold junk passes a byte sniff, then
 * Penpot refuses it (`invalid-image`) half way through a write. Raster
 * images go through `createImageBitmap` (a full decode), SVG through an
 * `<img>` (no scripts, no network). One page per call, in the render
 * browser (`@penpot-tools/chromium`, no image dependency).
 */
import { sharedChromium } from '@penpot-tools/chromium';
import { CHROMIUM_ARGS } from '../../render/browser.ts';
import { callInPage } from '../../render/page-scripts.ts';

export type DecodeResult = { width: number; height: number } | { error: string };

const chromium = sharedChromium({ name: 'image decoder', args: CHROMIUM_ARGS });

const DECODE_SOURCE = `async ([b64, type]) => {
  try {
    const blob = await (await fetch('data:' + type + ';base64,' + b64)).blob();
    if (type === 'image/svg+xml') {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return { width: img.naturalWidth, height: img.naturalHeight };
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}`;

/** Each image decoded (its pixel size) or why not, in order. */
export async function decodeImages(
  images: ReadonlyArray<{ bytes: Uint8Array; type: string }>,
): Promise<DecodeResult[]> {
  if (!images.length) return [];
  return chromium.use(async (browser) => {
    const context = await browser.newContext({ javaScriptEnabled: true });
    try {
      const page = await context.newPage();
      await page.setContent('<!doctype html><title>decode</title>');
      const out: DecodeResult[] = [];
      for (const img of images)
        out.push(
          await callInPage<DecodeResult>(page, DECODE_SOURCE, [
            Buffer.from(img.bytes).toString('base64'),
            img.type,
          ]),
        );
      return out;
    } finally {
      await context.close();
    }
  });
}
