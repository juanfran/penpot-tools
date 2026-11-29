/**
 * A font Penpot does not have is reported once per import, naming the
 * elements whose text uses the substitute (a button's text is the button's).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

async function warnings(html: string): Promise<string[]> {
  return (await buildShapesFromHtml(html, { pageId: PAGE_ID, autoLoadFonts: false })).warnings;
}

describe('font substitution warning', () => {
  it('names the elements whose text uses the font, once', async () => {
    const w = await warnings(`
      <div data-name="Card" style="width:260px;padding:24px;font-family:Inter;display:flex;flex-direction:column;gap:12px">
        <p data-name="Plan">Pro</p>
        <button style="font-family:Arial;padding:8px 16px;background:#111;color:#fff">Buy now</button>
      </div>`);
    const fonts = w.filter((x) => /Arial/.test(x));
    expect(fonts).toEqual([
      'font "Arial" is not available in Penpot; 1 text uses "Arimo": <button> "Buy now"',
    ]);
  });

  it('aggregates every text and caps the list', async () => {
    const items = Array.from({ length: 8 }, (_, i) => `<p>Line ${i + 1}</p>`).join('');
    const w = await warnings(
      `<div style="width:200px;font-family:Arial;display:flex;flex-direction:column">${items}<p data-name="Last">x</p></div>`,
    );
    const fonts = w.filter((x) => /Arial/.test(x));
    expect(fonts).toEqual([
      'font "Arial" is not available in Penpot; 9 texts use "Arimo": <p> "Line 1", <p> "Line 2", <p> "Line 3", <p> "Line 4", <p> "Line 5" and 4 more',
    ]);
  });
});
