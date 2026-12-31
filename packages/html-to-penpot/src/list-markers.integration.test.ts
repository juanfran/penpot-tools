/**
 * List markers (`measure/list-markers.ts`): Chromium draws them as pseudo
 * content; the import writes them as text, where Chromium draws them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureWithRetry } from '@penpot-tools/chromium';
import { chromium, type Browser, type Page } from 'playwright';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml, PREFLIGHT_CSS } from './index';
import { LIST_MARKERS_SOURCE } from './measure/list-markers';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type S = {
  id: string;
  name: string;
  type: string;
  parentId: string;
  x: number;
  y: number;
  width: number;
  layout?: string;
  layoutFlexDir?: string;
  layoutItemMargin?: { m4?: number };
  content?: unknown;
};

function textOf(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { text?: string; children?: unknown[] };
  if (typeof n.text === 'string' && !n.children) return n.text;
  return (n.children ?? []).map(textOf).join('');
}

async function build(html: string) {
  const built = await buildShapesFromHtml(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = built.shapes as unknown as S[];
  return { shapes, warnings: built.warnings, texts: shapes.filter((s) => s.type === 'text') };
}

describe('list markers vs Chromium', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 420, height: 520 }, deviceScaleFactor: 1 });
  });
  afterAll(async () => {
    await browser.close();
  });

  /** Dark-pixel box of each 40px band, and the share of pixels that differ. */
  async function compare(html: string) {
    await page.setContent(
      `<style>${PREFLIGHT_CSS}</style><div id="penpot-inner" style="font:16px Arial">${html}</div>`,
    );
    const before = await captureWithRetry(() => page.screenshot());
    await page.evaluate(LIST_MARKERS_SOURCE);
    const after = await captureWithRetry(() => page.screenshot());
    const scan = await page.evaluate(
      async ([a, b]) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((res) => {
            const i = new Image();
            i.onload = () => res(i);
            i.src = `data:image/png;base64,${src}`;
          });
        const px = (img: HTMLImageElement) => {
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const x = c.getContext('2d')!;
          x.drawImage(img, 0, 0);
          return x.getImageData(0, 0, img.width, img.height).data;
        };
        const [ia, ib] = await Promise.all([load(a!), load(b!)]);
        const da = px(ia);
        const db = px(ib);
        const w = ia.width;
        const boxes = (d: Uint8ClampedArray) => {
          const out: number[][] = [];
          for (let band = 0; band * 40 < ia.height; band++) {
            let x0 = Infinity;
            let x1 = -1;
            for (let y = band * 40; y < Math.min(ia.height, band * 40 + 40); y++)
              for (let x = 0; x < w; x++)
                if (d[(y * w + x) * 4]! < 128) {
                  x0 = Math.min(x0, x);
                  x1 = Math.max(x1, x);
                }
            if (x1 >= 0) out.push([band, x0, x1]);
          }
          return out;
        };
        let bad = 0;
        for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i]! - db[i]!) > 96) bad++;
        return { before: boxes(da), after: boxes(db), bad: bad / (da.length / 4) };
      },
      [before.toString('base64'), after.toString('base64')],
    );
    return scan;
  }

  it('draws every kind of marker where Chromium draws it', async () => {
    const row = 'style="height:40px;margin:0"';
    const scan = await compare(`
      <ul style="list-style:disc;padding-left:40px"><li ${row}>Disc outside</li></ul>
      <ul style="list-style:square;padding-left:40px;font-size:24px"><li ${row}>Square 24px</li></ul>
      <ol style="list-style:decimal;padding-left:40px" start="9"><li ${row}>Nine</li><li ${row}>Ten</li></ol>
      <ol style="list-style:upper-roman;padding-left:60px" reversed><li ${row}>Two</li><li ${row}>One</li></ol>
      <ul style="list-style:'→ ';padding-left:40px"><li ${row}>String marker</li></ul>
      <ul style="list-style:disc inside;padding-left:20px"><li ${row}>
        Disc inside</li></ul>
      <ol style="list-style:lower-alpha inside;padding-left:20px"><li ${row}>Alpha inside</li></ol>
      <ul style="list-style:disc;padding-left:40px;width:200px"><li style="margin:0">A feature long enough to wrap onto a second line</li></ul>
      <ul style="list-style:disc;padding-left:40px"><li style="height:40px;width:150px">Authored width</li></ul>
      <ul style="list-style:disc;padding-left:40px"><li style="height:40px;background:#ddeeff">Painted item</li></ul>
    `);
    // Same ink, band by band (±1px: Chromium paints symbols as shapes).
    expect(scan.after.length).toBe(scan.before.length);
    scan.before.forEach(([band, x0, x1], i) => {
      const [b2, y0, y1] = scan.after[i]!;
      expect(b2, `band ${band}`).toBe(band);
      expect(Math.abs(y0! - x0!), `band ${band} left`).toBeLessThanOrEqual(1);
      expect(Math.abs(y1! - x1!), `band ${band} right`).toBeLessThanOrEqual(1);
    });
    expect(scan.bad).toBeLessThan(0.003);
  });
});

describe('list markers in the import', () => {
  it('an outside marker is a text beside the item text, hanging like the browser draws it', async () => {
    const { shapes, texts, warnings } = await build(`
      <div data-name="Card" style="width:260px;padding:24px;font:16px Arial">
        <ul data-name="Features" style="list-style:disc;padding-left:20px">
          <li>Unlimited projects</li>
          <li>Priority support</li>
          <li>Onboarding for the whole team, with a line that wraps</li>
        </ul>
      </div>`);
    const markers = texts.filter((t) => t.name === 'Marker');
    expect(markers.map((t) => textOf(t.content))).toEqual(['•', '•', '•']);
    expect(warnings.filter((w) => /wrapped to multiple lines/.test(w))).toEqual([]);
    const item = texts.find((t) => textOf(t.content) === 'Unlimited projects')!;
    const row = shapes.find((s) => s.id === item.parentId)!;
    expect(row).toMatchObject({ type: 'frame', layout: 'flex', layoutFlexDir: 'row' });
    expect(markers[0]!.parentId).toBe(row.id);
    // Arial 16px: ascent 14 → the bullet hangs ⌊14·2/3⌋ + 8 = 17px before the text
    expect(item.x - markers[0]!.x).toBeCloseTo(17, 0);
    // the row takes the marker in (nothing sticks out of it)
    expect(row.x).toBeCloseTo(markers[0]!.x, 0);
    expect(markers[0]!.layoutItemMargin?.m4 ?? 0).toBe(0);
    expect(warnings.filter((w) => /list marker/.test(w))).toEqual([
      '3 list marker(s) ("•") written as text layers, placed as the browser draws them: Penpot text has no lists',
    ]);
  });

  it('an item painting a box keeps it: its marker hangs out by a negative margin', async () => {
    const { texts, shapes } = await build(`
      <ul style="width:240px;list-style:disc;padding-left:24px;font:16px Arial">
        <li style="background:#eef">Boxed</li>
      </ul>`);
    const marker = texts.find((t) => t.name === 'Marker')!;
    const row = shapes.find((s) => s.id === marker.parentId)!;
    expect(row.x - marker.x).toBeCloseTo(17, 0);
    expect(marker.layoutItemMargin?.m4).toBeCloseTo(-17, 0);
  });

  it('numbers follow the list (start, reversed, value) and its counter style', async () => {
    const { texts } = await build(`
      <div style="width:300px">
        <ol style="list-style:decimal;padding-left:32px" start="3"><li>c</li><li value="7">g</li><li>h</li></ol>
        <ol style="list-style:lower-roman;padding-left:32px" reversed><li>b</li><li>a</li></ol>
        <ul style="list-style:'✓ ';padding-left:32px"><li>yes</li></ul>
      </div>`);
    expect(texts.filter((t) => t.name === 'Marker').map((t) => textOf(t.content))).toEqual([
      '3.',
      '7.',
      '8.',
      'ii.',
      'i.',
      '✓',
    ]);
  });

  it('an inside marker starts the item text; list-style none writes nothing', async () => {
    const { texts, warnings } = await build(`
      <div style="width:300px">
        <ul style="list-style:inside disc"><li>Inside</li></ul>
        <ul><li>Plain (preflight: no marker)</li></ul>
      </div>`);
    expect(texts.map((t) => textOf(t.content))).toEqual([
      '• Inside',
      'Plain (preflight: no marker)',
    ]);
    expect(warnings.filter((w) => /list marker/.test(w))).toHaveLength(1);
    const none = await build(`<ul style="width:200px"><li>a</li><li>b</li></ul>`);
    expect(none.warnings.filter((w) => /list marker/.test(w))).toEqual([]);
  });
});
