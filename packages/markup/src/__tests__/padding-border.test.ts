/**
 * Padding next to a border round-trips as authored: Penpot's strokes take no
 * layout space, so the import stores CSS padding + border; the read-back
 * writes the padding inside the border again, and the patch adds it back.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planPropagateTokens, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { pageObjects } from '../shapes.ts';
import { toEditableMarkup } from '../serialize.ts';
import { sameSizeText } from './helpers.ts';

const HTML = `<div data-name="Screen" style="width:400px;display:flex;flex-direction:column;padding:20px;font-family:Inter">
  <div data-name="Actions" style="display:flex;gap:12px;align-items:center;padding-top:16px;border-top:1px solid #e4e5ea">
    <div data-name="Go" style="width:80px;height:30px;background:#222222"></div>
  </div>
</div>`;

async function scene() {
  const file = makeFile();
  const imp = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: HTML,
    position: { x: 0, y: 0 },
  });
  applyChanges(file, imp.changes);
  const objects = pageObjects(file, file.pageId);
  const actions = Object.values(objects).find((o) => o.name === 'Actions')!.id as Uuid;
  return { file, root: imp.rootIds[0]!, actions };
}

describe('padding and border', () => {
  it('reads back as authored; unchanged writes nothing; edits keep the border inside', async () => {
    const { file, root, actions } = await scene();
    const pad = () => (pageObjects(file, file.pageId)[actions] as any).layoutPadding;
    expect(pad()).toMatchObject({ p1: 17, p2: 0, p3: 0, p4: 0 });
    const read = () => toEditableMarkup(file, [root], { pageId: file.pageId, legend: false });
    const tagOf = (m: string) => new RegExp(`<div data-id="${actions}"[^>]*>`).exec(m)![0];
    const plan = (m: string) =>
      planMarkupPatch({
        file,
        pageId: file.pageId,
        target: root,
        markup: m,
        measureText: sameSizeText,
      });
    const m1 = await read();
    expect(tagOf(m1)).toMatch(/padding:16px 0px 0px;border-top:1px solid #e4e5ea/);
    expect((await plan(m1)).changes).toEqual([]);
    // the gap only: padding untouched
    applyChanges(file, (await plan(m1.replace('gap:12px', 'gap:8px'))).changes);
    expect(pad()).toMatchObject({ p1: 17 });
    // the padding: 20px inside a 1px border
    const m2 = await read();
    applyChanges(
      file,
      (await plan(m2.replace('padding:16px 0px 0px', 'padding:20px 0px 0px'))).changes,
    );
    expect(pad()).toMatchObject({ p1: 21 });
    expect(tagOf(await read())).toContain('padding:20px 0px 0px');
    // a wider border keeps the CSS padding (the stored one follows)
    const m3 = await read();
    applyChanges(file, (await plan(m3.replace('border-top:1px', 'border-top:3px'))).changes);
    expect(pad()).toMatchObject({ p1: 23 });
    // a colour change leaves the padding alone
    const m4 = await read();
    applyChanges(file, (await plan(m4.replace('#e4e5ea', '#000000'))).changes);
    expect(pad()).toMatchObject({ p1: 23 });
    expect((await plan(await read())).changes).toEqual([]);
  });
});

describe('a token padding next to a border', () => {
  it("stores the token's value (not + border), warned, and token propagation changes nothing", async () => {
    const file = makeFile();
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [{ id: 't1' as Uuid, name: 'space.4', type: 'spacing', value: '16' }],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const imp = await planMarkupImport({
      file,
      pageId: file.pageId,
      position: { x: 0, y: 0 },
      markup: `<div data-name="Card" style="display:flex;flex-direction:column;width:200px;padding:var(--space-4);border:1px solid #e4e5ea">
        <div data-name="Body" style="height:30px;background:#222222"></div>
        <div data-name="Foot" style="height:10px;background:#222222"></div>
      </div>`,
    });
    applyChanges(file, imp.changes);
    const card = Object.values(pageObjects(file, file.pageId)).find((o) => o.name === 'Card')!;
    expect(card['appliedTokens']).toMatchObject({ p1: 'space.4', p4: 'space.4' });
    expect(card['layoutPadding']).toMatchObject({ p1: 16, p2: 16, p3: 16, p4: 16 });
    expect(imp.warnings.join('\n')).toMatch(
      /"Card": padding --space-4 is linked to the token's 16px; Penpot's border takes no room, so the content sits 1px closer to the edge than in the browser/,
    );
    // re-resolving the tokens (what a later token edit does) keeps the padding
    expect(
      planPropagateTokens(file).changes.filter(
        (c) => c.type === 'mod-obj' && (c as { id: string }).id === card.id,
      ),
    ).toEqual([]);
    // and the read-back writes it as the token
    const markup = await toEditableMarkup(file, [imp.rootIds[0]!], {
      pageId: file.pageId,
      legend: false,
    });
    expect(markup).toMatch(/padding:var\(--space-4, 16px\)/);
  });
});

describe('new flex children follow align-items: stretch', () => {
  it('a new tag in a stretch row takes the row height, like its siblings', async () => {
    const file = makeFile();
    const imp = await planMarkupImport({
      file,
      pageId: file.pageId,
      position: { x: 0, y: 0 },
      markup: `<div data-name="Tags" style="display:flex;gap:8px;width:300px;padding:0">
        <div data-name="Tag A" style="width:50px;height:25px;background:#eeeeee"></div>
        <div data-name="Tag B" style="width:50px;height:25px;background:#eeeeee"></div>
      </div>`,
    });
    applyChanges(file, imp.changes);
    const root = imp.rootIds[0]!;
    const markup = await toEditableMarkup(file, [root], { pageId: file.pageId, legend: false });
    expect(markup).not.toMatch(/align-items:/);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: root,
      markup: markup.replace(
        /(<div[^>]*data-name="Tag B"[^>]*><\/div>)/,
        '$1<div data-name="Tag C" style="width:40px;background-color:#dddddd"></div>',
      ),
      measureText: sameSizeText,
    });
    const add = plan.changes.find(
      (c: any) => c.type === 'add-obj' && c.obj.name === 'Tag C',
    ) as any;
    expect(add.obj).toMatchObject({ layoutItemVSizing: 'fill', height: 25 });
  });
});
