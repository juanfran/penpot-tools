/**
 * A text's grow type agrees with its layout sizing: Penpot ignores `fill` on
 * an axis the grow type sizes from the content (auto-width: both axes,
 * auto-height: the height), so `fill` + `auto-width` would shrink to the
 * content on the next text edit.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type S = {
  name: string;
  type: string;
  growType?: string;
  layoutItemHSizing?: string;
  layoutItemVSizing?: string;
};

async function texts(html: string): Promise<Map<string, S>> {
  const built = await buildShapesFromHtml(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = built.shapes as unknown as S[];
  return new Map(shapes.filter((s) => s.type === 'text').map((s) => [s.name, s]));
}

describe('text grow type vs layout sizing', () => {
  it('flex:1 + nowrap in a row is fill + auto-height, never fill + auto-width', async () => {
    const t = await texts(
      `<div data-name="Row" style="display:flex;align-items:center;gap:8px;width:320px">
        <span data-name="Label" style="flex:1;white-space:nowrap">Total due</span>
        <span data-name="Value" style="white-space:nowrap">$12.00</span>
      </div>`,
    );
    expect(t.get('Label')).toMatchObject({
      growType: 'auto-height',
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'auto',
    });
    expect(t.get('Value')).toMatchObject({
      growType: 'auto-width',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
  });

  it('a stretched nowrap text in a fixed-width column is fill + auto-height', async () => {
    const t = await texts(
      `<div data-name="Col" style="display:flex;flex-direction:column;width:200px">
        <span data-name="Short" style="white-space:nowrap;text-align:center">Centred</span>
      </div>`,
    );
    expect(t.get('Short')).toMatchObject({ growType: 'auto-height', layoutItemHSizing: 'fill' });
  });

  it('a nowrap line wider than its stretched box hugs (overflowing as in CSS)', async () => {
    const t = await texts(
      `<div data-name="Col" style="display:flex;flex-direction:column;width:120px">
        <span data-name="Wide" style="white-space:nowrap">A label that is wider than the box</span>
      </div>`,
    );
    expect(t.get('Wide')).toMatchObject({ growType: 'auto-width', layoutItemHSizing: 'auto' });
  });

  it('warns that nowrap does not survive a fill width', async () => {
    const built = await buildShapesFromHtml(
      `<div data-name="Row" style="display:flex;width:320px">
        <span data-name="Label" style="flex:1;white-space:nowrap">Total due</span>
      </div>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    expect(built.warnings.join('\n')).toMatch(/"Label".*white-space:nowrap on a fill-width text/);
  });

  it('data-sizing fill on both axes makes the text fixed', async () => {
    const t = await texts(
      `<div data-name="Row" style="display:flex;width:320px;height:40px;align-items:flex-start">
        <span data-name="Both" data-sizing="fill fill" style="white-space:nowrap">Hi</span>
      </div>`,
    );
    expect(t.get('Both')).toMatchObject({
      growType: 'fixed',
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fill',
    });
  });

  it('vertical fill on an auto-height text makes it fixed', async () => {
    const t = await texts(
      `<div data-name="Row" style="display:flex;width:320px;height:40px;align-items:flex-start">
        <span data-name="Tall" data-sizing="fill fill" style="flex:1">Some words here</span>
      </div>`,
    );
    expect(t.get('Tall')).toMatchObject({ growType: 'fixed', layoutItemVSizing: 'fill' });
  });
});
