/**
 * A negative cross-axis margin on a `fill` item: Penpot's flex layout does
 * not widen it as CSS stretch does. The patch warns from the sizing the
 * layer ends up with, not the one stored before the patch.
 */
import { describe, expect, it } from 'vitest';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { frame, rect, sameSizeText, uuid } from './helpers.ts';

const NOTE = 'a negative margin does not widen a fill layer in Penpot';

function column(sizing: 'fix' | 'fill') {
  const file = makeFile();
  const ids = { col: uuid(), a: uuid() };
  seed(file, file.pageId, [
    frame({
      id: ids.col,
      name: 'Col',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 16, p2: 16, p3: 16, p4: 16 },
      layoutAlignItems: 'start',
      layoutJustifyContent: 'start',
    }),
    rect({
      id: ids.a,
      name: 'A',
      x: 16,
      y: 16,
      width: sizing === 'fill' ? 268 : 100,
      height: 20,
      parentId: ids.col,
      frameId: ids.col,
      layoutItemHSizing: sizing,
      layoutItemVSizing: 'fix',
    }),
  ]);
  return { file, ids };
}

const tagOf = (m: string, id: string) => new RegExp(`<div data-id="${id}"[^>]*>`).exec(m)![0];
const withSizing = (tag: string, id: string, s: string) =>
  tag.includes('data-sizing=')
    ? tag.replace(/data-sizing="[^"]*"/, `data-sizing="${s}"`)
    : tag.replace(`data-id="${id}"`, `data-id="${id}" data-sizing="${s}"`);
const withStyle = (tag: string, decl: string) =>
  tag.replace(/style="([^"]*)"/, `style="$1;${decl}"`);

describe('negative cross margin on a fill item (patch)', () => {
  it('warns when the patch makes the layer fill', async () => {
    const { file, ids } = column('fix');
    const m = await toEditableMarkup(file, [ids.col], { pageId: file.pageId });
    const tag = tagOf(m, ids.a);
    const edited = m.replace(tag, withStyle(withSizing(tag, ids.a, 'fill fix'), 'margin:0 -16px'));
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.col,
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).toContain(NOTE);
  });

  it('does not warn when the patch makes it fixed', async () => {
    const { file, ids } = column('fill');
    const m = await toEditableMarkup(file, [ids.col], { pageId: file.pageId });
    const tag = tagOf(m, ids.a);
    const edited = m.replace(tag, withStyle(withSizing(tag, ids.a, 'fix fix'), 'margin:0 -16px'));
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.col,
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).not.toContain(NOTE);
  });

  it('warns on a new fill layer', async () => {
    const { file, ids } = column('fix');
    const m = await toEditableMarkup(file, [ids.col], { pageId: file.pageId });
    const tag = tagOf(m, ids.a);
    const edited = m.replace(
      tag,
      `<div data-name="Bleed" data-sizing="fill fix" style="height:10px;margin:0 -16px;background:#ff0000"></div>${tag}`,
    );
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.col,
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).toContain(`"Bleed" (rect, new): ${NOTE}`);
  });
});
