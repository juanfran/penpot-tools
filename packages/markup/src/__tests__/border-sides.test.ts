/**
 * Per-side borders (Penpot ≥ 2.19 `strokeWidthTop/Right/Bottom/Left`): the
 * editable markup writes them, the patch reads them back, and nothing is
 * dropped unless the markup removes the border.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;
const SIDES = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];

/** As the import stores it: uniform → `strokeWidth`; else per side, `strokeWidth` = top. */
function importedStroke(widths: number[], color = '#e3e6ee'): Rec {
  const s: Rec = {
    strokeColor: color,
    strokeOpacity: 1,
    strokeStyle: 'solid',
    strokeWidth: widths[0],
    strokeAlignment: 'inner',
  };
  if (!widths.every((w) => w === widths[0])) SIDES.forEach((k, i) => (s[k] = widths[i]));
  return s;
}

function scene(strokes: Rec[] = []) {
  const file = makeFile();
  const board = frame({ id: uuid(), name: 'Board', x: 0, y: 0, width: 400, height: 200 });
  const tab = rect({
    id: uuid(),
    name: 'Tab',
    x: 20,
    y: 20,
    width: 120,
    height: 40,
    parentId: board.id,
    frameId: board.id,
    strokes,
  });
  seed(file, file.pageId, [board, tab]);
  return { file, tab: tab.id as Uuid };
}

const read = (file: ReturnType<typeof makeFile>) =>
  toEditableMarkup(file, [], { pageId: file.pageId });
const plan = (file: ReturnType<typeof makeFile>, markup: string) =>
  planMarkupPatch({ file, pageId: file.pageId, target: 'page', markup, measureText: sameSizeText });
const tagOf = (markup: string, id: string) =>
  new RegExp(`<div data-id="${id}"[^>]*>`).exec(markup)![0];
const strokesOf = (file: ReturnType<typeof makeFile>, id: Uuid) =>
  (pageObjects(file, file.pageId)[id] as Rec)['strokes'] as Rec[];

const combos: number[][] = [];
for (let m = 0; m < 16; m++) combos.push([0, 1, 2, 3].map((b) => ((m >> b) & 1 ? 1 : 0)));
combos.push([2, 2, 2, 2], [1, 2, 3, 4], [0, 0, 3, 0]);

describe('per-side borders round trip', () => {
  for (const widths of combos) {
    it(`sides ${widths.join(' ')}: read back, unchanged writes nothing, a colour edit keeps the sides`, async () => {
      const { file, tab } = scene([importedStroke(widths)]);
      const markup = await read(file);
      const tag = tagOf(markup, tab);
      const uniform = widths.every((w) => w === widths[0]);
      if (uniform) expect(tag).toContain(`border:${widths[0]}px solid #e3e6ee`);
      else {
        ['top', 'right', 'bottom', 'left'].forEach((side, i) => {
          if (widths[i]) expect(tag).toContain(`border-${side}:${widths[i]}px solid #e3e6ee`);
          else expect(tag).not.toContain(`border-${side}:`);
        });
      }
      expect((await plan(file, markup)).changes).toEqual([]);
      const before = strokesOf(file, tab)[0]!;
      const recoloured = markup.replace(tag, tag.replaceAll('#e3e6ee', '#7c5cff'));
      const p = await plan(file, recoloured);
      applyChanges(file, p.changes);
      const after = strokesOf(file, tab);
      expect(after).toHaveLength(1);
      expect(after[0]).toEqual({ ...before, strokeColor: '#7c5cff' });
      expect((await plan(file, await read(file))).changes).toEqual([]);
    });
  }

  it('border-bottom on a layer without a border creates a per-side stroke', async () => {
    const { file, tab } = scene();
    const markup = await read(file);
    const tag = tagOf(markup, tab);
    const p = await plan(
      file,
      markup.replace(tag, tag.replace('style="', 'style="border-bottom:3px solid #21c7a8;')),
    );
    applyChanges(file, p.changes);
    expect(strokesOf(file, tab)).toEqual([
      {
        strokeAlignment: 'inner',
        strokeStyle: 'solid',
        strokeColor: '#21c7a8',
        strokeOpacity: 1,
        strokeWidth: 0,
        strokeWidthTop: 0,
        strokeWidthRight: 0,
        strokeWidthBottom: 3,
        strokeWidthLeft: 0,
      },
    ]);
    expect((await plan(file, await read(file))).changes).toEqual([]);
  });

  it('border-*-width longhands and border-width with four values', async () => {
    const { file, tab } = scene([importedStroke([1, 1, 1, 1])]);
    const markup = await read(file);
    const tag = tagOf(markup, tab);
    const p = await plan(
      file,
      markup.replace(
        tag,
        tag
          .replace('style="', 'style="')
          .replace(/border:1px solid #e3e6ee/, 'border:1px solid #e3e6ee;border-bottom-width:4px'),
      ),
    );
    applyChanges(file, p.changes);
    expect(strokesOf(file, tab)[0]).toMatchObject({
      strokeWidth: 1,
      strokeWidthBottom: 4,
      strokeWidthTop: 1,
    });
    const m2 = await read(file);
    const t2 = tagOf(m2, tab);
    const p2 = await plan(
      file,
      m2.replace(
        t2,
        t2
          .replace(/border-[a-z]+:[^;"]*;?/g, '')
          .replace(
            'style="',
            'style="border-style:solid;border-color:#e3e6ee;border-width:0 2px 0 2px;',
          ),
      ),
    );
    applyChanges(file, p2.changes);
    expect(strokesOf(file, tab)[0]).toMatchObject({
      strokeWidth: 0,
      strokeWidthTop: 0,
      strokeWidthRight: 2,
      strokeWidthBottom: 0,
      strokeWidthLeft: 2,
    });
  });

  it('a 0px border keeps its stroke when only its colour changes; removing the border removes it', async () => {
    const { file, tab } = scene([importedStroke([0, 0, 0, 0], '#7c5cff')]);
    const markup = await read(file);
    const tag = tagOf(markup, tab);
    expect(tag).toContain('border:0px solid #7c5cff');
    const p = await plan(file, markup.replace(tag, tag.replace('#7c5cff', '#ff0000')));
    applyChanges(file, p.changes);
    expect(strokesOf(file, tab)).toEqual([
      { ...importedStroke([0, 0, 0, 0]), strokeColor: '#ff0000' },
    ]);
    const m2 = await read(file);
    const t2 = tagOf(m2, tab);
    const p2 = await plan(file, m2.replace(t2, t2.replace(/border:[^;"]*;?/, '')));
    applyChanges(file, p2.changes);
    expect(strokesOf(file, tab)).toEqual([]);
  });

  it('an unreadable border part is refused, not dropped', async () => {
    const { file, tab } = scene([importedStroke([0, 0, 1, 0])]);
    const markup = await read(file);
    const tag = tagOf(markup, tab);
    const err = await plan(
      file,
      markup.replace(
        tag,
        tag.replace('border-bottom:1px solid #e3e6ee', 'border-bottom:1px wavy #e3e6ee'),
      ),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarkupError);
  });
});
