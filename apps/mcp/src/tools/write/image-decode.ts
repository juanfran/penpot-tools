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

/**
 * The markers (`https://penpot-tools.invalid/img/<n>`) a rendered element
 * draws, read from what Chromium computes: an `<img>`'s current source and
 * an element's own computed `background-image`, for elements with a box
 * (`display:none`, `hidden` and their content have none; `<noscript>` is
 * never drawn), so overridden declarations, `@media` / `@supports` that do
 * not apply and `<style media=print>` count for nothing. JavaScript off,
 * every request refused.
 */
const DRAWN_SOURCE = `() => {
  const out = [];
  const add = (s) => {
    for (const m of String(s || '').matchAll(/penpot-tools\\.invalid\\/img\\/(\\d+)/g)) out.push(Number(m[1]));
  };
  for (const el of document.querySelectorAll('*')) {
    if (el.closest('noscript') || !el.getClientRects().length) continue;
    if (el.localName === 'img') add(el.currentSrc || el.getAttribute('src'));
    add(getComputedStyle(el).backgroundImage);
  }
  return out;
}`;

/** Marker numbers drawn at any of `widths` (the markup laid out at each). */
export async function drawnMarkers(
  markup: string,
  widths: readonly number[],
): Promise<Set<number>> {
  return chromium.use(async (browser) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      await page.setContent(markup, { waitUntil: 'domcontentloaded' });
      const out = new Set<number>();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        for (const n of await callInPage<number[]>(page, DRAWN_SOURCE)) out.add(n);
      }
      return out;
    } finally {
      await context.close();
    }
  });
}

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
