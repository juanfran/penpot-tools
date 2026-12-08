/**
 * `SVG_EXPORT_SOURCE` in a real Chromium: the cleaning keeps every paint
 * server something references — Penpot writes text fills and custom
 * strokes as `style="fill: url(&quot;#id&quot;)"` — drops the unreferenced
 * ones, and the exported file draws what the page drew.
 */
import { chromium, type Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { CHROMIUM_ARGS } from '../screenshot.ts';
import { callInPage, SVG_EXPORT_SOURCE } from './page-scripts.ts';
import { decodePng, pixelAt, type DecodedPng } from './png.ts';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

// what Penpot's render page holds: a root <svg id="screenshot-<id>">
const RENDERED = `
<svg id="screenshot-${ID}" xmlns="http://www.w3.org/2000/svg" width="90" height="40" viewBox="0 0 90 40" style="display:block">
  <defs>
    <linearGradient id="fill-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#cc0000"/>
    </linearGradient>
    <linearGradient id="stroke-grad"><stop offset="0" stop-color="#0000ff"/><stop offset="1" stop-color="#0000cc"/></linearGradient>
    <linearGradient id="attr-grad"><stop offset="0" stop-color="#00aa00"/><stop offset="1" stop-color="#008800"/></linearGradient>
    <linearGradient id="only-in-pattern"><stop offset="0" stop-color="#ff00ff"/></linearGradient>
    <pattern id="unused-pattern" width="4" height="4"><rect width="4" height="4" fill="url(#only-in-pattern)"/></pattern>
    <clipPath id="unused-clip"><rect width="1" height="1"/></clipPath>
  </defs>
  <g class="text-fill"><rect x="0" y="0" width="30" height="40" style='fill: url("#fill-grad")'/></g>
  <rect x="38" y="6" width="14" height="28" fill="none" style="stroke: url('#stroke-grad'); stroke-width: 8"/>
  <rect x="60" y="0" width="30" height="40" fill="url(#attr-grad)"/>
</svg>`;

interface SvgExport {
  svg: string;
}

async function shot(page: Page, html: string): Promise<DecodedPng> {
  await page.setContent(`<body style="margin:0;background:#fff">${html}</body>`);
  await page.waitForLoadState('load');
  return decodePng(await page.screenshot({ clip: { x: 0, y: 0, width: 90, height: 40 } }));
}

describe('SVG_EXPORT_SOURCE', () => {
  it('keeps paint servers referenced from inline styles, drops unused defs, draws the same', async () => {
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage({ viewport: { width: 200, height: 100 } });
      const before = await shot(page, RENDERED);
      const out = (await callInPage(page, SVG_EXPORT_SOURCE, ID)) as SvgExport;
      expect(out.svg).toContain('id="fill-grad"');
      expect(out.svg).toContain('id="stroke-grad"');
      expect(out.svg).toContain('id="attr-grad"');
      expect(out.svg).not.toContain('unused-pattern');
      expect(out.svg).not.toContain('unused-clip');
      // only the dropped pattern used it
      expect(out.svg).not.toContain('only-in-pattern');
      expect(out.svg).not.toContain('class=');

      // the file as an <img>: same pixels as the page's render
      const src = `data:image/svg+xml;base64,${Buffer.from(out.svg).toString('base64')}`;
      const after = await shot(
        page,
        `<img src="${src}" width="90" height="40" style="display:block">`,
      );
      for (const [x, y] of [
        [10, 20], // gradient fill via style
        [36, 20], // gradient stroke via style
        [75, 20], // gradient fill via attribute
      ] as const) {
        const want = pixelAt(before, x, y);
        expect(want.slice(0, 3), `page pixel at ${x},${y}`).not.toEqual([255, 255, 255]);
        const got = pixelAt(after, x, y);
        for (let c = 0; c < 3; c++) expect(Math.abs(got[c]! - want[c]!)).toBeLessThanOrEqual(8);
      }
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("keeps an imported SVG's <style> classes and #shape ids, and a used gradient inside an unused mask", async () => {
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const html = `
<svg id="screenshot-${id}" xmlns="http://www.w3.org/2000/svg" width="90" height="40" viewBox="0 0 90 40" style="display:block">
  <style>@font-face { font-family: 'Inter'; src: url(http://example.test/inter.v20.woff2) format('woff2'); }</style>
  <defs>
    <mask id="unused-mask"><linearGradient id="kept-grad"><stop offset="0" stop-color="#0066ff"/><stop offset="1" stop-color="#0044cc"/></linearGradient><rect width="9" height="9" fill="#fff"/></mask>
  </defs>
  <g id="shape-${id}" class="frame-container junk">
    <style>#shape-${id} .cls-1 { fill: #00aa00 }</style>
    <rect class="cls-1 other" x="0" y="0" width="40" height="40"/>
  </g>
  <rect x="50" y="0" width="40" height="40" fill="url(#kept-grad)"/>
</svg>`;
    const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage({ viewport: { width: 200, height: 100 } });
      const before = await shot(page, html);
      const out = (await callInPage(page, SVG_EXPORT_SOURCE, id)) as SvgExport;
      expect(out.svg).toContain(`id="shape-${id}"`);
      expect(out.svg).toContain('class="cls-1"');
      expect(out.svg).not.toMatch(/junk|other|frame-container/);
      expect(out.svg).not.toContain('unused-mask');
      expect(out.svg).toContain('id="kept-grad"');
      const src = `data:image/svg+xml;base64,${Buffer.from(out.svg).toString('base64')}`;
      const after = await shot(
        page,
        `<img src="${src}" width="90" height="40" style="display:block">`,
      );
      for (const [x, y] of [
        [20, 20], // colour from the <style> class rule
        [70, 20], // the gradient that sat in the mask
      ] as const) {
        const want = pixelAt(before, x, y);
        expect(want.slice(0, 3), `page pixel at ${x},${y}`).not.toEqual([255, 255, 255]);
        const got = pixelAt(after, x, y);
        for (let c = 0; c < 3; c++) expect(Math.abs(got[c]! - want[c]!)).toBeLessThanOrEqual(8);
      }
    } finally {
      await browser.close();
    }
  }, 30_000);
});
