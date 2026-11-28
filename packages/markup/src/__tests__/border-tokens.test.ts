/**
 * Border-width tokens: Penpot ≥ 2.19 stores them per side
 * (`strokeWidthTop/Right/Bottom/Left`, as the import writes); files from
 * before keep the single `strokeWidth` key. Reading back and patching agree.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

const SIDES = {
  strokeWidthTop: 'bw',
  strokeWidthRight: 'bw',
  strokeWidthBottom: 'bw',
  strokeWidthLeft: 'bw',
};

function scene(appliedTokens: Record<string, string>, sideWidths = true) {
  const file = makeFile();
  const board = frame({ id: uuid(), name: 'Board', x: 0, y: 0, width: 400, height: 200 });
  const box = rect({
    id: uuid(),
    name: 'Box',
    x: 20,
    y: 20,
    width: 100,
    height: 60,
    parentId: board.id,
    frameId: board.id,
    strokes: [
      {
        strokeAlignment: 'inner',
        strokeStyle: 'solid',
        strokeColor: '#222222',
        strokeOpacity: 1,
        strokeWidth: 2,
        ...(sideWidths
          ? { strokeWidthTop: 2, strokeWidthRight: 2, strokeWidthBottom: 2, strokeWidthLeft: 2 }
          : {}),
      },
    ],
    appliedTokens,
  });
  seed(file, file.pageId, [board, box]);
  return { file, box: box.id as Uuid };
}

const plan = (file: ReturnType<typeof makeFile>, markup: string) =>
  planMarkupPatch({ file, pageId: file.pageId, target: 'page', markup, measureText: sameSizeText });
const shapeOf = (file: ReturnType<typeof makeFile>, id: Uuid) =>
  pageObjects(file, file.pageId)[id] as Record<string, any>;

describe('border-width tokens', () => {
  it('per-side keys read back as the border width var(); unchanged writes nothing', async () => {
    const { file } = scene(SIDES);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(markup).toMatch(/border:var\(--bw, 2px\) solid #222222/);
    expect(markup).not.toMatch(/data-tokens="[^"]*strokeWidth/);
    expect((await plan(file, markup)).changes).toEqual([]);
  });

  it('another token writes the four per-side keys; a literal width removes them', async () => {
    const { file, box } = scene(SIDES);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await plan(file, markup.replace('var(--bw, 2px)', 'var(--bw-thick, 4px)'));
    applyChanges(file, p.changes);
    const s = shapeOf(file, box);
    expect(s.appliedTokens).toEqual({
      strokeWidthTop: 'bw-thick',
      strokeWidthRight: 'bw-thick',
      strokeWidthBottom: 'bw-thick',
      strokeWidthLeft: 'bw-thick',
    });
    expect(s.strokes[0]).toMatchObject({ strokeWidth: 4, strokeWidthTop: 4, strokeWidthLeft: 4 });
    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect((await plan(file, again)).changes).toEqual([]);
    const lit = await plan(file, again.replace(/var\(--bw-thick, 4px\)/, '3px'));
    applyChanges(file, lit.changes);
    expect(Object.keys(shapeOf(file, box).appliedTokens ?? {})).toEqual([]);
    expect(shapeOf(file, box).strokes[0]).toMatchObject({ strokeWidth: 3, strokeWidthBottom: 3 });
  });

  it('a pre-2.19 strokeWidth key reads back too; editing it moves to per-side keys', async () => {
    const { file, box } = scene({ strokeWidth: 'bw' }, false);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(markup).toMatch(/border:var\(--bw, 2px\)/);
    expect((await plan(file, markup)).changes).toEqual([]);
    const p = await plan(file, markup.replace('var(--bw, 2px)', 'var(--bw2, 3px)'));
    applyChanges(file, p.changes);
    expect(shapeOf(file, box).appliedTokens).toEqual({
      strokeWidthTop: 'bw2',
      strokeWidthRight: 'bw2',
      strokeWidthBottom: 'bw2',
      strokeWidthLeft: 'bw2',
    });
  });
});
