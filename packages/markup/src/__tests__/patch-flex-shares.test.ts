/**
 * Patch findings of the designer-report verifier (8ca3e6f, slice B):
 *
 * - F1: a patch that adds or changes `min-width` / `max-width` on `flex:1`
 *   items gets the import's fill-share rule (html-to-penpot
 *   `layout/fill-shares.ts`): the items the browser holds at their min (that
 *   Penpot would grow past it) are stored fixed at that size, warned, so
 *   Penpot's layout pass keeps the browser's split; one held at its max
 *   stays fill (B5 F1: fixed, it starved its siblings on a later resize);
 *   what still differs is warned with both sizes.
 * - F5: a new text whose span has a background is one text (its background
 *   warned as dropped), not "created as a board".
 */
import { describe, expect, it } from 'vitest';
import {
  planEdit,
  simulate,
  withLayout,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import type { Change } from '@penpot-tools/penpot-model';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

type TestFile = ReplicaFile & { pageId: Uuid };
type Renderer = 'svg' | 'wasm';

/** `changes` plus the layout pass the engine runs, applied. */
async function written(file: TestFile, changes: Change[], renderer: Renderer) {
  const lay = await withLayout(file, changes, { measureText: sameSizeText as never, renderer });
  return simulate(file, lay.changes).post as TestFile;
}

const byName = (f: ReplicaFile, pageId: Uuid, name: string): Rec =>
  Object.values(pageObjects(f, pageId)).find((o) => o['name'] === name)!;

/** Imports `html`, laid out; then patches the root's editable markup with `edit`. */
async function importThenPatch(
  html: string,
  root: string,
  edit: (markup: string) => string,
  renderer: Renderer,
) {
  const { file } = cardFile();
  const imp = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: html,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const imported = await written(file, imp.changes, renderer);
  const pageId = file.pageId;
  const target = byName(imported, pageId, root)['id'] as Uuid;
  const markup = await toEditableMarkup(imported, [target], { pageId, renderer });
  const plan = await planMarkupPatch({
    file: imported,
    pageId,
    target,
    markup: edit(markup),
    measureText: sameSizeText,
    serialize: { renderer },
  });
  const after = await written(imported, plan.changes, renderer);
  const again = await planMarkupPatch({
    file: after,
    pageId,
    target,
    markup: await toEditableMarkup(after, [target], { pageId, renderer }),
    measureText: sameSizeText,
    serialize: { renderer },
  });
  return {
    after,
    pageId,
    width: (n: string) => byName(after, pageId, n)['width'] as number,
    sizing: (n: string) => byName(after, pageId, n)['layoutItemHSizing'],
    warnings: plan.warnings.join('\n'),
    roundTrip: again.changes.length,
  };
}

/** Sets the `style` of the element named `name` with `fn`. */
const restyle = (name: string, fn: (style: string) => string) => (markup: string) => {
  const re = new RegExp(`(data-name="${name}"[^>]*?style=")([^"]*)"`);
  expect(markup).toMatch(re);
  return markup.replace(re, (_m, head: string, style: string) => `${head}${fn(style)}"`);
};

const ROW = `<div data-name="PRow" style="display:flex;gap:8px;width:660px">
  <div data-name="PA" style="width:240px;height:40px;background:#d97706"></div>
  <div data-name="PB" style="flex:1;height:40px;min-width:150px;max-width:260px;background:#b45309"></div>
  <div data-name="PC" style="flex:1;height:40px;min-width:150px;max-width:260px;background:#92400e"></div>
</div>`;

const PAIR = `<div data-name="PPair" style="display:flex;gap:8px;width:660px">
  <div data-name="PT1" style="flex:1;height:40px;background:#0284c7"></div>
  <div data-name="PT2" style="flex:1;height:40px;background:#0369a1"></div>
</div>`;

describe('F1: a patch on flex:1 min / max sizes shares as the browser does', () => {
  it.each(['svg', 'wasm'] as const)(
    'a min the browser holds is stored fixed: 240 / 250 / 154 (%s layout)',
    async (renderer) => {
      const r = await importThenPatch(
        ROW,
        'PRow',
        restyle('PB', (s) =>
          s
            .replace('min-width:150px', 'min-width:250px')
            .replace('max-width:260px', 'max-width:400px'),
        ),
        renderer,
      );
      expect([r.width('PA'), r.width('PB'), r.width('PC')]).toEqual([240, 250, 154]);
      expect(r.sizing('PB')).toBe('fix');
      expect(r.sizing('PC')).toBe('fill');
      expect(r.warnings).not.toMatch(/shares the space/);
      expect(r.roundTrip).toBe(0);
    },
  );

  it.each(['svg', 'wasm'] as const)(
    'min-width added to one of two flex:1 items: the browser split 400 / 252 (%s layout)',
    async (renderer) => {
      // PT1 is held at 400 in the browser (flex:1 alone would give 326);
      // Penpot alone would share 526 / 126
      const r = await importThenPatch(
        PAIR,
        'PPair',
        restyle('PT1', (s) => `${s};min-width:400px`),
        renderer,
      );
      expect([r.width('PT1'), r.width('PT2')]).toEqual([400, 252]);
      expect(r.roundTrip).toBe(0);
      expect(r.sizing('PT1')).toBe('fix');
      expect(r.warnings).not.toMatch(/shares the space/);
    },
  );

  it('an inactive min (the browser draws 326 / 326) is warned with both sizes', async () => {
    const r = await importThenPatch(
      PAIR,
      'PPair',
      restyle('PT2', (s) => `${s};min-width:200px`),
      'svg',
    );
    expect(r.warnings).toMatch(/"PPair".*Penpot shares the space of its fill layers/);
    expect(r.warnings).toContain('"PT1" 326px in the browser, 226px in Penpot');
    expect(r.warnings).toContain('"PT2" 326px in the browser, 426px in Penpot');
    expect(r.sizing('PT1')).toBe('fill');
  });

  it('the frozen min is warned: it no longer stretches', async () => {
    const r = await importThenPatch(
      PAIR,
      'PPair',
      restyle('PT1', (s) => `${s};min-width:400px`),
      'svg',
    );
    expect(r.warnings).toContain(
      '"PT1" is stored at a fixed width of 400px (its min-width, where the browser held it; as fill Penpot would draw it 526px',
    );
    expect(r.warnings).toContain('It no longer stretches when "PPair" grows');
  });

  it.each(['svg', 'wasm'] as const)(
    'B5 F1: a new flex:1 item held at its max stays fill; a later resize collapses nothing (%s layout)',
    async (renderer) => {
      const MROW = `<div data-name="MRow" style="display:flex;gap:8px;padding:8px;width:552px;height:76px;box-sizing:border-box"><div data-name="M1" style="margin:4px 40px;min-width:80px;max-width:160px;flex:1;height:40px;background:#6366f1"></div><div data-name="M2" style="flex:1;height:60px;background:#22c55e"></div><div data-name="M3" style="width:100px;height:40px;margin-top:20px;background:#f59e0b"></div></div>`;
      const r = await importThenPatch(
        MROW,
        'MRow',
        (m) =>
          m.replace(
            /(data-name="M3"[^>]*><\/div>)/,
            '$1<div data-name="M4" style="flex:1;margin:10px;min-width:50px;max-width:90px;height:30px;background:#111111"></div>',
          ),
        renderer,
      );
      const m4 = byName(r.after, r.pageId, 'M4');
      expect([m4['layoutItemHSizing'], m4['width'], m4['layoutItemMaxW']]).toEqual([
        'fill',
        90,
        90,
      ]);
      expect(r.roundTrip).toBe(0);
      const row = byName(r.after, r.pageId, 'MRow');
      const ed = planEdit(r.after, {
        pageId: r.pageId,
        ops: [{ op: 'resize', ids: row['id'] as Uuid, width: 392 }],
      });
      const narrow = await written(r.after, ed.changes, renderer);
      const w = (n: string) =>
        Math.round((byName(narrow, r.pageId, n)['width'] as number) * 100) / 100;
      // at 9044ad3: M4 fixed at 90 and M2 0.01 (Chromium: 80 / 22 / 100 / 50)
      expect([w('M1'), w('M2'), w('M3'), w('M4')]).toEqual([87.33, 7.34, 100, 57.33]);
    },
  );

  it('a paint-only patch of such a board checks nothing and writes only the paint', async () => {
    const r = await importThenPatch(
      ROW,
      'PRow',
      restyle('PC', (s) => s.replace('#92400e', '#000000')),
      'svg',
    );
    expect(r.warnings).not.toMatch(/shares the space/);
    expect(r.sizing('PB')).toBe('fill');
  });
});

describe('F5: a new text with a span background', () => {
  it('is one text: the background is warned as dropped, no board warning', async () => {
    const r = await importThenPatch(
      PAIR,
      'PPair',
      (m) =>
        m.replace(
          /<\/div>\s*$/,
          '<div data-type="text" data-name="PNew"><p>A <span style="background:#ffff00">b</span></p></div></div>',
        ),
      'svg',
    );
    expect(r.warnings).not.toContain('created as a board');
    expect(r.warnings).toContain('a background on an inline span');
    expect(byName(r.after, r.pageId, 'PNew')['type']).toBe('text');
  });

  it('a plain <p> with such a span is a text too', async () => {
    const r = await importThenPatch(
      PAIR,
      'PPair',
      (m) =>
        m.replace(
          /<\/div>\s*$/,
          '<p data-name="PNew2">A <span style="background:#ffff00">b</span></p></div>',
        ),
      'svg',
    );
    expect(r.warnings).not.toContain('created as a board');
    expect(byName(r.after, r.pageId, 'PNew2')['type']).toBe('text');
  });
});
