/**
 * Form controls keep what they draw: an input its placeholder / value, a
 * select its option and arrow, a checkbox a visible box with its tick.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
type Rec = Record<string, any>;

describe('form controls', () => {
  it('placeholder, value, select and checkbox are drawn', async () => {
    const built = await buildShapesFromHtml(
      `<div data-name="Form" style="width:300px;display:flex;flex-direction:column;gap:8px;font-size:14px">
<input data-name="Email" placeholder="you@example.com" style="padding:8px;border:1px solid #cccccc">
<input data-name="City" value="Madrid" style="padding:8px;border:1px solid #cccccc">
<select data-name="Country"><option>Spain</option><option selected>France</option></select>
<input data-name="Agree" type="checkbox" checked>
</div>`,
      { pageId: PAGE_ID, autoLoadFonts: false, rootPosition: { x: 0, y: 0 } },
    );
    const shapes = built.shapes as unknown as Rec[];
    const named = (n: string) => shapes.find((s) => s['name'] === n)!;
    const kids = (n: string) =>
      ((named(n)['shapes'] as string[]) ?? []).map((id) => shapes.find((s) => s['id'] === id)!);
    const textOf = (s: Rec) =>
      s['content'].children[0].children[0].children.map((l: Rec) => l['text']).join('');
    const email = kids('Email');
    expect(email.map(textOf)).toEqual(['you@example.com']);
    expect(email[0]!['content'].children[0].children[0].children[0].fills[0].fillColor).toBe(
      '#757575',
    );
    expect(kids('City').map(textOf)).toEqual(['Madrid']);
    expect(kids('Country').map(textOf).sort()).toEqual(['France', '▾']);
    const agree = named('Agree');
    expect(agree['fills'][0].fillColor).toBe('#0075ff');
    expect(kids('Agree').map(textOf)).toEqual(['✓']);
  });

  it('keep the sizing the CSS asks for: width:100% and stretched controls fill', async () => {
    const built = await buildShapesFromHtml(
      `<style>.wide{width:100%}</style><div data-name="Form" style="width:300px;display:flex;flex-direction:column;align-items:flex-start;gap:8px;font-size:14px">
<input data-name="Pct" style="width:100%;padding:8px;border:1px solid #cccccc;box-sizing:border-box">
<input data-name="Cls" class="wide" style="padding:8px;border:1px solid #cccccc;box-sizing:border-box">
<input data-name="Self" style="align-self:stretch;padding:8px;border:1px solid #cccccc">
<input data-name="Fixed" style="width:120px;padding:8px;border:1px solid #cccccc">
<input data-name="Plain" style="padding:8px;border:1px solid #cccccc">
</div>`,
      { pageId: PAGE_ID, autoLoadFonts: false, rootPosition: { x: 0, y: 0 } },
    );
    const shapes = built.shapes as unknown as Rec[];
    const named = (n: string) => shapes.find((s) => s['name'] === n)!;
    for (const n of ['Pct', 'Cls', 'Self']) {
      expect(named(n)['layoutItemHSizing'], n).toBe('fill');
      expect(named(n)['width'], n).toBe(300);
    }
    // an authored px width stays fixed (the import preflight is border-box)
    expect(named('Fixed')['layoutItemHSizing']).toBe('fix');
    expect(named('Fixed')['width']).toBe(120);
    expect(named('Plain')['layoutItemHSizing']).toBe('fix');
  });

  it.each([
    ['input.a{width:100%} :where(.form input.a){width:90px}'],
    ['.form .a{width:100%} input:not(.b){width:90px}'],
    [':where(select, input){width:100%}'],
  ])('reads the width of the rule that wins in CSS: %s', async (css) => {
    const built = await buildShapesFromHtml(
      `<style>${css}</style><div class="form" style="width:300px;display:flex;flex-direction:column;align-items:flex-start"><input class="a" data-name="In"></div>`,
      { pageId: PAGE_ID, autoLoadFonts: false, rootPosition: { x: 0, y: 0 } },
    );
    const input = (built.shapes as unknown as Rec[]).find((s) => s['name'] === 'In')!;
    expect(input['layoutItemHSizing']).toBe('fill');
  });
});
