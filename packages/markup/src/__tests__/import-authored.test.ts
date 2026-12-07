/**
 * What the author wrote survives import and reads back: a text's authored
 * width and alignment, layout-item margins (negative ones too, in flex and
 * grid boards), and the patch warns when Penpot cannot do what a margin does
 * in CSS.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { pageObjects } from '../shapes.ts';
import { toEditableMarkup } from '../serialize.ts';
import { sameSizeText } from './helpers.ts';

async function imported(markup: string) {
  const file = makeFile();
  const imp = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup,
    position: { x: 0, y: 0 },
    build: { autoLoadFonts: false },
  });
  applyChanges(file, imp.changes);
  const objects = pageObjects(file, file.pageId);
  const byName = (n: string) => Object.values(objects).find((o) => o.name === n)!;
  const root = imp.rootIds[0]!;
  const read = () => toEditableMarkup(file, [root], { pageId: file.pageId, legend: false });
  const tag = (m: string, n: string) => new RegExp(`<div[^>]*data-name="${n}"[^>]*>`).exec(m)![0];
  const plan = (m: string) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target: root,
      markup: m,
      measureText: sameSizeText,
    });
  return { file, imp, byName, read, tag, plan };
}

describe('authored text width', () => {
  it('a centred nowrap label with a width stays a fixed-width centred text', async () => {
    const s = await imported(
      `<div data-name="Lib" style="position:relative;width:300px;height:100px">
        <div data-name="Button" style="position:absolute;left:28px;top:41px;width:144px;height:40px;background:#236063">
          <div data-name="Label" style="position:absolute;left:0;top:10px;width:144px;text-align:center;white-space:nowrap;color:#ffffff">Plan a session</div>
        </div>
      </div>`,
    );
    expect(s.byName('Label')).toMatchObject({ growType: 'auto-height', width: 144 });
    const m = await s.read();
    const label = s.tag(m, 'Label');
    expect(label).toMatch(/data-grow="auto-height"/);
    expect(label).toMatch(/width:144px/);
    expect(m).toMatch(/text-align:center/);
    expect((await s.plan(m)).changes).toEqual([]);
  });
});

describe('layout-item margins round-trip', () => {
  it('flex: negative and positive margins read back as written; unchanged writes nothing', async () => {
    const s = await imported(
      `<div data-name="Card" style="display:flex;flex-direction:column;width:400px;padding:16px;box-sizing:border-box;background:#eeeeee">
        <div data-name="Days" style="display:flex;flex-direction:column;margin:0 -16px"><div data-name="Row" style="height:20px;background:#ff0000"></div></div>
        <div data-name="Note" style="display:flex;flex-direction:column;margin:4px 8px 2px"><div data-name="Row2" style="height:20px;background:#ff0000"></div></div>
      </div>`,
    );
    expect(s.imp.warnings.join('\n')).toMatch(/"Days": a negative margin does not widen/);
    const m = await s.read();
    expect(s.tag(m, 'Days')).toMatch(/width:400px;margin:0px -16px/);
    expect(s.tag(m, 'Note')).toMatch(/margin:4px 8px 2px/);
    expect((await s.plan(m)).changes).toEqual([]);
    // a negative margin written on a fill layer by a patch is warned
    const p = await s.plan(m.replace('margin:4px 8px 2px', 'margin:0px -16px'));
    expect(p.warnings.join('\n')).toMatch(
      /"Note" \(frame \w+\): a negative margin does not widen a fill layer in Penpot/,
    );
  });

  it('grid: a cell child keeps its margin in the read-back', async () => {
    const s = await imported(
      `<div data-name="Grid" style="display:grid;grid-template-columns:100px 100px;gap:8px;width:208px">
        <div data-name="A" style="height:40px;margin:4px;background:#dddddd"></div>
        <div data-name="B" style="height:40px;background:#dddddd"></div>
      </div>`,
    );
    expect(s.byName('A')).toMatchObject({ layoutItemMargin: { m1: 4, m2: 4, m3: 4, m4: 4 } });
    const m = await s.read();
    expect(s.tag(m, 'A')).toMatch(/margin:4px/);
    expect((await s.plan(m)).changes).toEqual([]);
  });

  it('a simple margin reads back as the editor lays it out (m1..m4 as stored)', async () => {
    const s = await imported(
      `<div data-name="Col" style="display:flex;flex-direction:column;width:200px">
        <div data-name="A" style="height:20px;margin:6px;background:#dddddd"></div>
      </div>`,
    );
    const a = s.byName('A') as Record<string, unknown>;
    // leftovers of a `multiple` margin: the WASM layout reads all four
    // (docs/penpot-deviations.md)
    a['layoutItemMargin'] = { m1: 2, m2: 10, m3: 0, m4: 0 };
    a['layoutItemMarginType'] = 'simple';
    expect(s.tag(await s.read(), 'A')).toMatch(/margin:2px 10px 0px 0px/);
  });
});
