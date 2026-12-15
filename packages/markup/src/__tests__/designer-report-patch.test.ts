/**
 * Patch findings of the designer-report verifier (c1c8e65, slice B): a
 * patch stores what the import stores for the same CSS.
 *
 * - F1: `width:600px; max-width:100%` and `height:200px; max-height:60px`
 *   are the browser's clamped box (flex: `fill` capped at the length; a
 *   plain board: the box, min / max noted, not refused); `%` min / max are
 *   resolved or noted, never refused.
 * - F2: an element added to a grid without a size stretches over its cell
 *   (`fill`), never `auto` on a rect, so a later resize keeps the tracks.
 * - F3: a `conic-gradient()` layer is dropped with the import's warning, the
 *   rest written.
 * - F4: a background on a text's `<span>` is warned, as the import does.
 * - F6: `background-size` on a gradient says what happens to a gradient.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planEdit, simulate, withLayout } from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { validateChanges } from '@penpot-tools/penpot-model';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { frame, rect, sameSizeText, text, uuid } from './helpers.ts';

type Layout = Record<string, unknown>;

const COLUMN: Layout = {
  layout: 'flex',
  layoutFlexDir: 'column',
  layoutGap: { rowGap: 10, columnGap: 10 },
  layoutPadding: { p1: 20, p2: 20, p3: 20, p4: 20 },
  layoutAlignItems: 'stretch',
  layoutJustifyContent: 'start',
};

/** A 400×300 board `B` (with `layout`) holding a rect `A`; the patch appends `add` to it. */
async function patchInto(layout: Layout, add: string) {
  const file = makeFile();
  const ids = { b: uuid(), a: uuid() };
  seed(file, file.pageId, [
    frame({ id: ids.b, name: 'B', x: 0, y: 0, width: 400, height: 300, ...layout }),
    rect({
      id: ids.a,
      name: 'A',
      x: 20,
      y: 20,
      width: 100,
      height: 20,
      parentId: ids.b,
      frameId: ids.b,
      ...(layout['layout'] ? { layoutItemHSizing: 'fix', layoutItemVSizing: 'fix' } : {}),
    }),
  ]);
  const m = await toEditableMarkup(file, [ids.b], { pageId: file.pageId });
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: ids.b,
    markup: m.replace(/<\/div>\s*$/, `${add}\n</div>`),
    measureText: sameSizeText,
  });
  // what the backend accepts (a null min / max is refused)
  const valid = validateChanges(plan.changes);
  expect(valid.ok ? [] : valid.errors).toEqual([]);
  applyChanges(file, plan.changes);
  const objects = pageObjects(file, file.pageId);
  const byName = (n: string) => Object.values(objects).find((o) => o['name'] === n)!;
  return { byName, warnings: plan.warnings.join('\n') };
}

describe('F1: max-width / max-height in a patch', () => {
  it('flex column: the clamped box; max-width:100% on a length is fill capped at it', async () => {
    const { byName, warnings } = await patchInto(
      COLUMN,
      '<div data-name="Banner" style="width:600px;max-width:100%;height:40px;background:#f60"></div>' +
        '<div data-name="Clamp" style="height:200px;max-height:60px;background:#06f"></div>' +
        '<div data-name="Half" style="width:400px;max-width:50%;height:20px;background:#69c"></div>',
    );
    expect(byName('Banner')).toMatchObject({
      width: 360,
      height: 40,
      layoutItemHSizing: 'fill',
      layoutItemMaxW: 600,
    });
    expect(byName('Clamp')).toMatchObject({ height: 60, layoutItemMaxH: 60 });
    expect(byName('Half')).toMatchObject({ width: 180, layoutItemHSizing: 'fix' });
    expect(warnings).toContain(
      '"Half" (rect, new): max-width:50% holds it at 180px: stored fixed at that size (Penpot has no relative min / max size)',
    );
  });

  it('a % max on a fill item is resolved against the parent content box, noted', async () => {
    const { byName, warnings } = await patchInto(
      COLUMN,
      '<div data-name="Fill" style="align-self:stretch;max-width:25%;height:20px;background:#69c"></div>',
    );
    expect(byName('Fill')).toMatchObject({
      width: 90,
      layoutItemHSizing: 'fill',
      layoutItemMaxW: 90,
    });
    expect(warnings).toContain('"Fill" (rect, new): max-width:25% stored as 90px');
  });

  it('a board without layout: the clamped box, min / max noted instead of refused', async () => {
    const { byName, warnings } = await patchInto(
      {},
      '<div data-name="Banner" style="position:absolute;left:0;top:60px;width:600px;max-width:100%;height:40px;background:#f60"></div>',
    );
    expect(byName('Banner')).toMatchObject({ x: 0, y: 60, width: 400, height: 40 });
    expect(warnings).toContain(
      '"Banner" (rect, new): max-width not stored (Penpot has min / max sizes only on flex / grid children); the layer keeps the size the browser lays out',
    );
  });
});

/** Imports `html` into an empty file and lays it out, as write_markup import. */
type TestFile = ReplicaFile & { pageId: Uuid };

async function imported(html: string): Promise<TestFile> {
  const file = makeFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: html,
    position: { x: 0, y: 0 },
    build: { autoLoadFonts: false },
  });
  const lay = await withLayout(file, plan.changes, { measureText: sameSizeText as never });
  return Object.assign(simulate(file, lay.changes).post, { pageId: file.pageId });
}

const nameOf = (file: TestFile, n: string) =>
  Object.values(pageObjects(file, file.pageId)).find((o) => o['name'] === n)! as Rec;

describe('F2: an element a patch adds to a grid without a size', () => {
  it('stretches over its cell (fill) and a later resize keeps the fr tracks', async () => {
    let file = await imported(
      `<div data-name="Grid" style="display:grid;grid-template-columns:1fr 2fr 120px;gap:8px;width:500px;background:#eee">
        <div data-name="H1" style="grid-column:2 / span 2;height:40px;background:#f66"></div>
        <div data-name="H2" style="grid-row:1 / span 2;height:40px;background:#6c6"></div>
        <div data-name="H3" style="height:40px;background:#69f"></div>
        <div data-name="H4" style="grid-column:span 3;height:40px;background:#fc6"></div>
        <div data-name="H5" style="grid-column:3;grid-row:4;height:40px;background:#c6f"></div>
        <div data-name="H6" style="height:40px;background:#6cf"></div>
      </div>`,
    );
    const grid = nameOf(file, 'Grid');
    const m = await toEditableMarkup(file, [grid['id'] as Uuid], { pageId: file.pageId });
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: grid['id'] as Uuid,
      markup: m.replace(
        /<\/div>\s*$/,
        '<div data-name="N1" style="grid-row:2;grid-column:3;background:#000"></div>' +
          '<div data-name="N2" style="grid-row:4;grid-column:2;background:#a00"></div>\n</div>',
      ),
      measureText: sameSizeText,
    });
    let lay = await withLayout(file, plan.changes, { measureText: sameSizeText as never });
    file = Object.assign(simulate(file, lay.changes).post, { pageId: file.pageId });
    for (const n of ['N1', 'N2'])
      expect(nameOf(file, n)).toMatchObject({
        layoutItemHSizing: 'fill',
        layoutItemVSizing: 'fill',
      });
    // what an `edit` resize does: the layout pass lays the grid out at 300px
    const resize = planEdit(file, {
      pageId: file.pageId,
      ops: [{ op: 'resize', ids: grid['id'] as Uuid, width: 300 }],
    });
    lay = await withLayout(file, resize.changes, { measureText: sameSizeText as never });
    file = Object.assign(simulate(file, lay.changes).post, { pageId: file.pageId });
    // 300 − 2 gaps − 120 = 164 for 1fr 2fr: 54.67 / 109.33
    expect(nameOf(file, 'H2')['width']).toBeCloseTo(54.67, 1);
    expect(nameOf(file, 'N2')['width']).toBeCloseTo(109.33, 1);
    expect(nameOf(file, 'N1')['width']).toBeCloseTo(120, 1);
    const right = (nameOf(file, 'Grid')['x'] as number) + 300;
    for (const n of ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'N1', 'N2']) {
      const o = nameOf(file, n);
      expect((o['x'] as number) + (o['width'] as number)).toBeLessThanOrEqual(right + 0.01);
    }
  });

  it('a rect added to a flex row without a width is fixed, not hugging nothing', async () => {
    const { byName } = await patchInto(
      { ...COLUMN, layoutFlexDir: 'row' },
      '<div data-name="Dot" style="height:10px;background:#000"></div>',
    );
    expect(byName('Dot')['layoutItemHSizing']).toBe('fix');
  });
});

describe('F3 / F6: background layers a patch cannot write', () => {
  it('drops a conic-gradient layer with the import warning and writes the rest', async () => {
    const { byName, warnings } = await patchInto(
      {},
      '<div data-name="Conic" style="position:absolute;left:0;top:0;width:50px;height:50px;background:conic-gradient(red, blue)"></div>' +
        '<div data-name="Stack" style="position:absolute;left:0;top:60px;width:50px;height:50px;background:conic-gradient(red, blue), linear-gradient(90deg, #000000, #ffffff), #ff0000"></div>',
    );
    expect(byName('Conic')['fills']).toEqual([]);
    const fills = byName('Stack')['fills'] as Rec[];
    expect(fills).toHaveLength(2);
    expect((fills[0]!['fillColorGradient'] as Rec)['type']).toBe('linear');
    expect(fills[1]).toMatchObject({ fillColor: '#ff0000' });
    expect(warnings).toContain(
      '"Conic" (rect, new): background layer "conic-gradient(red, blue)" is not supported (only linear/radial gradients): dropped',
    );
    expect(warnings).toContain(
      '"Stack" (rect, new): background layer "conic-gradient(red, blue)" is not supported',
    );
  });

  it('a repeating gradient is drawn once, warned', async () => {
    const { byName, warnings } = await patchInto(
      {},
      '<div data-name="Rep" style="position:absolute;left:0;top:0;width:50px;height:50px;background:repeating-linear-gradient(90deg, #000000 0px, #ffffff 10px)"></div>',
    );
    expect((byName('Rep')['fills'] as Rec[])[0]!['fillColorGradient']).toBeDefined();
    expect(warnings).toContain('repeating-linear-gradient is not supported by Penpot; drawn once');
  });

  it('background-size on a gradient talks about the gradient', async () => {
    const file = makeFile();
    const ids = { b: uuid(), r: uuid() };
    seed(file, file.pageId, [
      frame({ id: ids.b, name: 'B', x: 0, y: 0, width: 200, height: 200 }),
      rect({
        id: ids.r,
        name: 'G',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        parentId: ids.b,
        frameId: ids.b,
        fills: [
          {
            fillOpacity: 1,
            fillColorGradient: {
              type: 'linear',
              startX: 0.5,
              startY: 0,
              endX: 0.5,
              endY: 1,
              width: 1,
              stops: [
                { color: '#000000', opacity: 1, offset: 0 },
                { color: '#ffffff', opacity: 1, offset: 1 },
              ],
            },
          },
        ],
      }),
    ]);
    const m = await toEditableMarkup(file, [ids.b], { pageId: file.pageId });
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.b,
      markup: m.replace(/(data-name="G"[^>]*style="[^"]*)"/, '$1;background-size:10px 10px"'),
      measureText: sameSizeText,
    });
    const w = plan.warnings.join('\n');
    expect(w).toContain('"G" (rect ' /* id prefix follows */);
    expect(w).toContain(
      'background-size "10px 10px" on a gradient is not supported; the gradient fills the whole shape',
    );
    expect(w).not.toContain('image fills');
  });
});

describe('F4: a background on a text span', () => {
  it('is warned as the import warns it; the text is written', async () => {
    const file = makeFile();
    const ids = { b: uuid(), t: uuid() };
    seed(file, file.pageId, [
      frame({ id: ids.b, name: 'B', x: 0, y: 0, width: 300, height: 100 }),
      text({
        id: ids.t,
        name: 'T',
        parentId: ids.b,
        frameId: ids.b,
        text: 'Some highlighted text',
      }),
    ]);
    const m = await toEditableMarkup(file, [ids.b], { pageId: file.pageId });
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.b,
      markup: m.replace(
        '>Some highlighted text<',
        '>Some <span style="background:#ff0">highlighted</span> text<',
      ),
      measureText: sameSizeText,
    });
    expect(plan.changes.length).toBeGreaterThan(0);
    expect(plan.warnings.join('\n')).toContain(
      'a background on an inline span (background:#ff0) is not supported inside a Penpot text; dropped',
    );
  });
});

describe('F5: angled linear gradients follow the editor renderer', () => {
  const ADD =
    '<div data-name="Angle" style="position:absolute;left:0;top:0;width:352px;height:80px;background:linear-gradient(45deg, #ff0000, #0000ff)"></div>';

  async function written(renderer?: 'svg' | 'wasm') {
    const file = makeFile();
    const b = uuid();
    seed(file, file.pageId, [frame({ id: b, name: 'B', x: 0, y: 0, width: 400, height: 200 })]);
    const serialize = renderer ? { renderer } : {};
    const m = await toEditableMarkup(file, [b], { pageId: file.pageId, ...serialize });
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: b,
      markup: m.replace(/<\/div>\s*$/, `${ADD}\n</div>`),
      measureText: sameSizeText,
      serialize,
    });
    applyChanges(file, plan.changes);
    const g = (
      Object.values(pageObjects(file, file.pageId)).find((o) => o['name'] === 'Angle')![
        'fills'
      ] as Rec[]
    )[0]!['fillColorGradient'] as Rec;
    return { file, b, g, serialize };
  }

  it('svg: stored in box units (what Penpot SVG draws as 45deg), read back as 45deg, a round trip writes nothing', async () => {
    const { file, b, g, serialize } = await written('svg');
    const wasm = (await written()).g;
    // the SVG renderer draws the gradient in the unit box: the stored end
    // point differs from the pixel-space (wasm) one on a non-square box
    expect(Math.abs((g['endX'] as number) - (wasm['endX'] as number))).toBeGreaterThan(0.05);
    const m = await toEditableMarkup(file, [b], { pageId: file.pageId, ...serialize });
    expect(m).toContain('linear-gradient(45deg');
    const again = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: b,
      markup: m,
      measureText: sameSizeText,
      serialize,
    });
    expect(again.changes).toEqual([]);
  });

  it('wasm (default): pixel space, read back as 45deg', async () => {
    const { file, b } = await written();
    expect(await toEditableMarkup(file, [b], { pageId: file.pageId })).toContain(
      'linear-gradient(45deg',
    );
  });
});
