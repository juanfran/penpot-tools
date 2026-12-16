/**
 * Designer report 4.7: a copy given a px main size through `flex` /
 * `flex-basis` keeps it, as a plain board with the same CSS does (fix on
 * the parent's main axis at that size), in import and patch, in a row and
 * in a column. Checked after the layout pass, as `executeWrite` writes it.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Objects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;

const CHIP = `<div data-main="Chip" style="display:inline-flex;align-self:flex-start;padding:4px 8px;background:#eeeeee"><span data-name="Label">Hi</span></div>`;

async function laidOut(file: ReplicaFile, plan: { changes: any[]; intents?: any }) {
  const intents = plan.intents ? { intents: plan.intents } : {};
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    ...intents,
  });
  return simulate(file, lay.changes, intents).post;
}

async function importRow(row: string, column = false) {
  const file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const dir = column ? 'flex-direction:column;height:600px;align-items:flex-start' : 'width:900px';
  const plan = await planMarkupImport({
    file,
    pageId,
    position: { x: 0, y: 0 },
    markup: `<div data-name="Root" style="display:flex;flex-direction:column;gap:20px;width:1000px">
      ${CHIP}
      <div data-name="Row" style="display:flex;gap:8px;${dir}">${row}</div>
    </div>`,
    build: { autoLoadFonts: false },
  });
  const post = await laidOut(file, plan);
  const o = pageObjects(post, pageId) as Objects;
  const named = (n: string) => Object.values(o).find((s) => s['name'] === n) as Rec;
  return { plan, post, pageId, named };
}

describe('flex-basis on a component copy', () => {
  it('import, row: flex:0 0 260px and flex-basis:260px fix the copy at 260, as a plain board', async () => {
    const { plan, named } = await importRow(
      `<div data-name="Plain" style="flex:0 0 260px;display:flex;padding:4px 8px;box-sizing:border-box;background:#00f"><span>Plain</span></div>
       <div data-name="Short" data-component="Chip" style="flex:0 0 260px"><span data-name="Label">A</span></div>
       <div data-name="Long" data-component="Chip" style="flex-basis:260px;flex-shrink:0"><span data-name="Label">B</span></div>`,
    );
    expect(named('Plain')).toMatchObject({ width: 260, layoutItemHSizing: 'fix' });
    for (const n of ['Short', 'Long']) {
      expect(named(n)['componentId'], n).toBeDefined();
      expect(named(n)['layoutItemHSizing'], n).toBe('fix');
      expect(named(n)['width'], n).toBeCloseTo(260, 1);
    }
    expect(plan.warnings.filter((w) => /"(Short|Long)"/.test(w))).toEqual([]);
  });

  it('import, column: a px flex-basis is the copy’s height', async () => {
    const { named } = await importRow(
      `<div data-name="Tall" data-component="Chip" style="flex:0 0 120px"></div>`,
      true,
    );
    expect(named('Tall')['layoutItemVSizing']).toBe('fix');
    expect(named('Tall')['height']).toBeCloseTo(120, 1);
    // its width still hugs (the main's)
    expect(named('Tall')['layoutItemHSizing']).toBe('auto');
  });

  it('import: flex:1 fills; flex:none and flex:0 0 auto keep the main’s hug', async () => {
    const { named } = await importRow(
      `<div data-name="Grow" data-component="Chip" style="flex:1"></div>
       <div data-name="None" data-component="Chip" style="flex:none"></div>
       <div data-name="Auto" data-component="Chip" style="flex:0 0 auto"></div>`,
    );
    expect(named('Grow')['layoutItemHSizing']).toBe('fill');
    expect(named('None')['layoutItemHSizing']).toBe('auto');
    expect(named('Auto')['layoutItemHSizing']).toBe('auto');
  });

  it('import: a flex-basis from a class rule fixes the copy too', async () => {
    const { named } = await importRow(
      `<style>.basis { flex: 0 0 200px; }</style>
       <div data-name="Classy" class="basis" data-component="Chip"></div>`,
    );
    expect(named('Classy')['layoutItemHSizing']).toBe('fix');
    expect(named('Classy')['width']).toBeCloseTo(200, 1);
  });

  it('patch: a new copy with flex-basis, and an existing hugging copy given one, are fixed at it', async () => {
    const { post, pageId, named } = await importRow(
      `<div data-name="Old" data-component="Chip"></div>`,
    );
    const row = named('Row');
    const old = named('Old');
    expect(old['layoutItemHSizing']).toBe('auto');
    const markup = await toEditableMarkup(post, [row['id'] as Uuid], { pageId, legend: false });
    const tag = new RegExp(`<div data-id="${String(old['id'])}"[^>]*>`).exec(markup)![0];
    const edited = markup
      .replace(tag, tag.replace(/style="/, 'style="flex:0 0 240px;'))
      .replace(
        /<\/div>\s*$/,
        `<div data-component="Chip" data-name="New" style="flex-basis:220px;flex-shrink:0"></div></div>`,
      );
    const plan = await planMarkupPatch({
      file: post,
      pageId,
      target: row['id'] as Uuid,
      markup: edited,
      measureText: sameSizeText,
    });
    const after = pageObjects(await laidOut(post, plan), pageId) as Objects;
    const by = (n: string) => Object.values(after).find((s) => s['name'] === n) as Rec;
    expect(by('New')).toMatchObject({ layoutItemHSizing: 'fix' });
    expect(by('New')['width']).toBeCloseTo(220, 1);
    expect(by('Old')).toMatchObject({ layoutItemHSizing: 'fix' });
    expect(by('Old')['width']).toBeCloseTo(240, 1);
  });
});
