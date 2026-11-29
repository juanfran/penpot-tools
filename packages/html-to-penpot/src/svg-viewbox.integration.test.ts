/**
 * Inline `<svg>` placement against Chromium itself: each drawn element's
 * box in the browser (`getBoundingClientRect`, what the measurer trusts)
 * equals the box of the shape we build, for viewBoxes with an offset origin
 * and every kind of `preserveAspectRatio`, and the warnings name the viewBox
 * and how it fits (design trial round 4: a wave cropped with
 * `viewBox="0 132 560 164"` in a 358×164 box looked shifted).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { buildShapesFromHtml } from './index';

const PAGE = '00000000-0000-0000-0000-000000000001' as never;
// Leaves are told apart by name: data-name on every drawn element.
const WAVE = (attrs: string) =>
  `<svg data-name="Wave" ${attrs}>` +
  '<rect data-name="sky" x="0" y="0" width="560" height="296" fill="#cdeee9"/>' +
  '<circle data-name="sun" cx="420" cy="170" r="30" fill="#f6c453"/>' +
  '<path data-name="sea" d="M0 200 C 120 160 240 240 560 190 L 560 296 L 0 296 Z" fill="#138784"/>' +
  '</svg>';

const CASES: Array<[string, string]> = [
  ['offset origin, meet (round 4)', 'width="358" height="164" viewBox="0 132 560 164"'],
  [
    'offset origin, xMinYMax meet',
    'width="358" height="164" viewBox="0 132 560 164" preserveAspectRatio="xMinYMax meet"',
  ],
  [
    'offset origin, slice',
    'width="200" height="164" viewBox="40 132 400 164" preserveAspectRatio="xMidYMid slice"',
  ],
  [
    'offset origin, none',
    'width="358" height="164" viewBox="0 132 560 164" preserveAspectRatio="none"',
  ],
  ['negative origin', 'width="280" height="120" viewBox="-12 -20 686 280"'],
];

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

type Box = { x: number; y: number; width: number; height: number };

async function browserBoxes(html: string): Promise<Record<string, Box>> {
  const page = await browser.newPage();
  try {
    await page.setContent(`<body style="margin:0">${html}</body>`);
    return await page.evaluate(() => {
      const out: Record<string, Box> = {};
      for (const el of document.querySelectorAll('[data-name]')) {
        const r = el.getBoundingClientRect();
        out[el.getAttribute('data-name')!] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      return out;
    });
  } finally {
    await page.close();
  }
}

describe('inline svg viewBox placement matches Chromium', () => {
  for (const [label, attrs] of CASES) {
    it(label, async () => {
      // Absolutely placed above its holder, as in the trial (top:-44px).
      const html = `<div data-name="Card" style="position:relative;width:400px;height:300px;overflow:hidden"><div data-name="Holder" style="position:absolute;left:10px;top:60px;width:358px;height:120px">${WAVE(
        attrs.replace(/^/, 'style="position:absolute;left:0;top:-44px" '),
      )}</div></div>`;
      const want = await browserBoxes(html);
      const built = await buildShapesFromHtml(html, { pageId: PAGE, autoLoadFonts: false });
      const shapes = built.shapes as unknown as Array<{ name: string; selrect: Box }>;
      const card = shapes.find((s) => s.name === 'Card')!.selrect;
      for (const name of ['Wave', 'sky', 'sun', 'sea']) {
        const got = shapes.find((s) => s.name === name)!.selrect;
        const exp = want[name]!;
        // page-relative to the card in both
        expect(got.x - card.x, `${name} x`).toBeCloseTo(exp.x - want['Card']!.x, 1);
        expect(got.y - card.y, `${name} y`).toBeCloseTo(exp.y - want['Card']!.y, 1);
        expect(got.width, `${name} width`).toBeCloseTo(exp.width, 1);
        expect(got.height, `${name} height`).toBeCloseTo(exp.height, 1);
      }
    });
  }

  it('names the viewBox in the fit and crop warnings', async () => {
    const html = `<div data-name="Card" style="position:relative;width:400px;height:300px">${WAVE(
      'width="358" height="164" viewBox="0 132 560 164"',
    )}</div>`;
    const built = await buildShapesFromHtml(html, { pageId: PAGE, autoLoadFonts: false });
    const w = built.warnings.find((x) => x.startsWith('"Wave"'));
    expect(w).toContain(
      'viewBox "0 132 560 164" in a 358×164 box: xMidYMid meet scales it ×0.639 and centres it, 29.6px empty above and below (as in the browser)',
    );
    expect(w).toContain(
      'its 358×164 viewport (viewBox "0 132 560 164") crops 1 layer drawn outside it (up to 54.8px above), as the browser does',
    );
  });
});
