/**
 * Layout-item margins: kept as `layoutItemMargin`, and a negative cross-axis
 * margin on a stretched item (a list bleeding to its card's edges) becomes a
 * fixed size, since Penpot's fill stays inside a fixed board's padding.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type S = Record<string, unknown> & { name: string };

async function build(html: string) {
  const built = await buildShapesFromHtml(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = built.shapes as unknown as S[];
  return { byName: (n: string) => shapes.find((s) => s.name === n)!, warnings: built.warnings };
}

describe('layout-item margins', () => {
  it('a negative cross margin on a stretched item keeps the browser width as fixed, warned', async () => {
    const { byName, warnings } = await build(
      `<div data-name="Card" style="display:flex;flex-direction:column;width:400px;padding:16px;background:#eee">
        <div data-name="Days" style="display:flex;flex-direction:column;margin:0 -16px"><div data-name="Row" style="height:20px;background:red"></div></div>
        <div data-name="Note" style="display:flex;flex-direction:column;margin:4px 8px"><div style="height:20px;background:red"></div></div>
      </div>`,
    );
    expect(byName('Days')).toMatchObject({
      x: 0,
      width: 400,
      layoutItemHSizing: 'fix',
      layoutItemMargin: { m1: 0, m2: -16, m3: 0, m4: -16 },
      layoutItemMarginType: 'multiple',
    });
    // positive margins keep fill (Penpot subtracts them from the line, as CSS)
    expect(byName('Note')).toMatchObject({
      layoutItemHSizing: 'fill',
      layoutItemMargin: { m1: 4, m2: 8, m3: 4, m4: 8 },
    });
    expect(warnings.join('\n')).toMatch(
      /"Days": a negative margin does not widen a stretched layer in Penpot; imported with a fixed width \(400px\)/,
    );
  });

  it('a stretched card in a row that hugs its height hugs its content, no frozen min-height', async () => {
    const { byName } = await build(
      `<div data-name="Row" style="display:flex;gap:16px;width:600px">
        <div data-name="Forecast" style="flex:1;display:flex;flex-direction:column;gap:4px;padding:12px;background:#fff;border-radius:12px">
          <div style="height:40px;background:#ddd"></div><div style="height:40px;background:#ddd"></div><div style="height:40px;background:#ddd"></div>
        </div>
        <div data-name="Side" style="width:200px;display:flex;flex-direction:column;padding:12px;background:#fff"><div style="height:30px;background:#ddd"></div></div>
      </div>`,
    );
    expect(byName('Row')).toMatchObject({ layoutItemVSizing: 'auto' });
    expect(byName('Forecast')).toMatchObject({ layoutItemVSizing: 'auto', height: 152 });
    expect(byName('Forecast')['layoutItemMinH']).toBeUndefined();
    expect(byName('Side')).toMatchObject({ layoutItemVSizing: 'fill', height: 152 });
    expect(byName('Side')['layoutItemMinH']).toBeUndefined();
  });

  it('keeps an authored min-height on a stretched card', async () => {
    const { byName } = await build(
      `<div data-name="Row" style="display:flex;gap:16px;width:600px">
        <div data-name="A" style="flex:1;min-height:200px;display:flex;flex-direction:column;background:#fff"><div style="height:40px;background:#ddd"></div></div>
        <div data-name="B" style="flex:1;display:flex;flex-direction:column;background:#fff"><div style="height:30px;background:#ddd"></div></div>
      </div>`,
    );
    expect(byName('A')).toMatchObject({ layoutItemMinH: 200 });
    expect(byName('B')['layoutItemMinH']).toBeUndefined();
  });

  it('a paragraph wrapped by a max-width box with margins stays a wrapped text (designer report 4.3)', async () => {
    const { byName } = await build(
      `<div data-name="Col" style="width:600px;display:flex;flex-direction:column;align-items:flex-start">
        <div data-name="C2" style="margin:8px 16px;padding:12px;max-width:240px;background:#22C55E"><p style="margin:0">Text with a max width that should wrap onto more lines</p></div>
      </div>`,
    );
    // The walker counted the merged <p>'s own box as a line holding both:
    // a one-line auto-width text 441px wide, sticking out of the 240px box.
    const text = byName('C2 text');
    expect(text).toMatchObject({ growType: 'auto-height', width: 216 });
    expect(text['height'] as number).toBeGreaterThan(30);
    expect(byName('C2')).toMatchObject({ width: 240, layoutItemMaxW: 240 });
  });
});
