/**
 * Penpot allows `$` in token names; CSS does not in a custom property name,
 * so the markup writes it escaped (`var(--radius\$sm, 6px)`, converter
 * `cssVarIdent`) and reads the escape back to the token.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planTokens, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { tokensCssOf } from '../import.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

function dollarFile() {
  const file = makeFile();
  const board = frame({
    id: uuid(),
    name: 'Board',
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 8, columnGap: 8 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const box = rect({
    id: uuid(),
    name: 'Box',
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    r1: 6,
    r2: 6,
    r3: 6,
    r4: 6,
    parentId: board.id,
    frameId: board.id,
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
    fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    appliedTokens: {
      fill: 'brand$main',
      r1: 'radius$sm',
      r2: 'radius$sm',
      r3: 'radius$sm',
      r4: 'radius$sm',
    },
  });
  seed(file, file.pageId, [board, box]);
  applyChanges(
    file,
    planTokens(file, [
      {
        op: 'create-set',
        name: 'base',
        tokens: [
          { name: 'brand$main', type: 'color', value: '#ff0000' },
          { name: 'radius$sm', type: 'border-radius', value: '6' },
        ],
      },
    ]).changes,
  );
  return { file, board: board.id as Uuid, box: box.id as Uuid };
}

async function plan(file: ReturnType<typeof dollarFile>['file'], markup: string) {
  return planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup,
    measureText: sameSizeText,
  });
}

describe('`$` in token names', () => {
  it('the markup writes the escaped var once, and sending it back changes nothing', async () => {
    const { file } = dollarFile();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(markup).toContain('var(--radius\\$sm, 6px)');
    expect(markup).toContain('var(--brand\\$main');
    expect(markup).not.toMatch(/--[\w-]*[^\\\w-]\$/);
    // a token the style shows is not repeated in data-tokens
    expect(markup).not.toMatch(/data-tokens="[^"]*\$/);
    const p = await plan(file, markup);
    expect(p.changes).toEqual([]);
  });

  it('a new element takes a `$` token from its escaped var', async () => {
    const { file, board } = dollarFile();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const next = markup.replace(
      /(<div data-id="[^"]+" data-type="rect" data-name="Box"[^>]*><\/div>)/,
      '$1<div data-name="Note" style="width:50px;height:20px;flex-shrink:0;background-color:var(--brand\\$main, #000000);border-radius:var(--radius\\$sm, 2px)"></div>',
    );
    expect(next).not.toBe(markup);
    const p = await plan(file, next);
    applyChanges(file, p.changes);
    const objects = pageObjects(file, file.pageId) as Record<string, any>;
    const note = Object.values(objects).find((o) => o.name === 'Note')!;
    expect(note.parentId).toBe(board);
    // the token's value, not the fallback
    expect(note.fills).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
    expect(note.r1).toBe(6);
    expect(note.appliedTokens).toMatchObject({ fill: 'brand$main', r1: 'radius$sm' });
    expect(p.warnings.join('\n')).not.toMatch(/not defined|fallback/);
  });

  it('the import design block declares the escaped name', () => {
    const { file } = dollarFile();
    const css = tokensCssOf(file);
    expect(css).toContain('--radius\\$sm: 6px;');
    expect(css).toContain('--brand\\$main: #ff0000;');
  });
});
