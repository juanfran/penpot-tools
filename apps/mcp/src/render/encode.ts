/**
 * PNG → JPEG / WebP for get_screenshot and download_asset (`format`), with
 * the canvas encoder of the render browser (no image dependency). JPEG has
 * no alpha: transparent pixels go on white. Quality 0.9.
 */
import { sharedChromium } from '@penpot-tools/chromium';
import { CHROMIUM_ARGS } from './browser.ts';
import { callInPage } from './page-scripts.ts';

export type RasterFormat = 'png' | 'jpeg' | 'webp';

export const RASTER_MIME: Record<RasterFormat, 'image/png' | 'image/jpeg' | 'image/webp'> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/** File extension of each format (`.jpg` for JPEG, as Penpot's exporter names it). */
export const RASTER_EXT: Record<RasterFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' };

/** The format a path's extension names (`.jpg` / `.jpeg` → jpeg), else undefined. */
export function rasterFormatOf(path: string): RasterFormat | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (ext === 'png') return 'png';
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  if (ext === 'webp') return 'webp';
  return undefined;
}

const chromium = sharedChromium({ name: 'image encoder', args: CHROMIUM_ARGS });

const ENCODE_SOURCE = `async ([b64, type, quality]) => {
  const img = new Image();
  img.src = 'data:image/png;base64,' + b64;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d');
  if (type === 'image/jpeg') {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
  }
  g.drawImage(img, 0, 0);
  const url = c.toDataURL(type, quality);
  if (!url.startsWith('data:' + type)) throw new Error('this browser cannot encode ' + type);
  return url.slice(url.indexOf(',') + 1);
}`;

/** `png` as `format` (PNG passes through). */
export async function encodeRaster(png: Buffer, format: RasterFormat): Promise<Buffer> {
  if (format === 'png') return png;
  const b64 = await chromium.use(async (browser) => {
    const context = await browser.newContext({ javaScriptEnabled: true });
    try {
      const page = await context.newPage();
      await page.setContent('<!doctype html><title>encode</title>');
      return await callInPage<string>(page, ENCODE_SOURCE, [
        png.toString('base64'),
        RASTER_MIME[format],
        0.9,
      ]);
    } finally {
      await context.close();
    }
  });
  return Buffer.from(b64, 'base64');
}
