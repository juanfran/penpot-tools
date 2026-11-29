/**
 * A text's grow type agrees with its layout sizing in patch mode as in
 * import (html-to-penpot `textGrowForSizing`): Penpot ignores `fill` on an
 * axis the grow type sizes from the content, so `fill` + `auto-width` would
 * shrink back to the content on the next text edit.
 */
import { describe, expect, it } from 'vitest';
import type { Change, Uuid } from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { frame, rect, sameSizeText, text, uuid } from './helpers.ts';

type Add = Change & { obj: Record<string, unknown> };

function row() {
  const file = makeFile();
  const ids = { row: uuid(), box: uuid(), label: uuid() };
  seed(file, file.pageId, [
    frame({
      id: ids.row,
      name: 'Row',
      x: 0,
      y: 0,
      width: 400,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutAlignItems: 'start',
      layoutJustifyContent: 'start',
    }),
    rect({
      id: ids.box,
      name: 'Box',
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      parentId: ids.row,
      frameId: ids.row,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    }),
    text({
      id: ids.label,
      name: 'Label',
      x: 40,
      y: 0,
      width: 80,
      height: 20,
      text: 'Hi',
      parentId: ids.row,
      frameId: ids.row,
      growType: 'auto-width',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    }),
  ]);
  return { file, ids };
}

async function patch(file: ReturnType<typeof row>['file'], target: Uuid, markup: string) {
  return planMarkupPatch({ file, pageId: file.pageId, target, markup, measureText: sameSizeText });
}

describe('text grow type follows its layout sizing (patch)', () => {
  it('a new flex:1 text is auto-height, not auto-width + fill', async () => {
    const { file, ids } = row();
    const m = await toEditableMarkup(file, [ids.row], { pageId: file.pageId });
    const re = new RegExp(`(<div data-id="${ids.box}"[^>]*></div>)`);
    const plan = await patch(
      file,
      ids.row,
      m.replace(re, '$1<span data-name="New" style="flex:1">Hello</span>'),
    );
    const add = plan.changes.find((c) => c.type === 'add-obj') as Add;
    expect(add.obj).toMatchObject({
      name: 'New',
      growType: 'auto-height',
      layoutItemHSizing: 'fill',
    });
  });

  it('a new flex:1 nowrap text: auto-height too, the lost nowrap warned as in import', async () => {
    const { file, ids } = row();
    const m = await toEditableMarkup(file, [ids.row], { pageId: file.pageId });
    const re = new RegExp(`(<div data-id="${ids.box}"[^>]*></div>)`);
    const plan = await patch(
      file,
      ids.row,
      m.replace(re, '$1<span data-name="New" style="flex:1;white-space:nowrap">Hello</span>'),
    );
    const add = plan.changes.find((c) => c.type === 'add-obj') as Add;
    expect(add.obj).toMatchObject({ growType: 'auto-height', layoutItemHSizing: 'fill' });
    expect(plan.warnings.join('\n')).toContain(
      'white-space:nowrap on a fill-width text: imported as auto-height, so it wraps if its line outgrows the box',
    );
  });

  it('an existing auto-width text made fill becomes auto-height', async () => {
    const { file, ids } = row();
    const m = await toEditableMarkup(file, [ids.row], { pageId: file.pageId });
    const tag = new RegExp(`<div data-id="${ids.label}"[^>]*>`).exec(m)![0];
    const edited = tag.includes('data-sizing=')
      ? tag.replace(/data-sizing="[^"]*"/, 'data-sizing="fill auto"')
      : tag.replace(`data-id="${ids.label}"`, `data-id="${ids.label}" data-sizing="fill auto"`);
    const plan = await patch(file, ids.row, m.replace(tag, edited));
    const ops = plan.changes
      .filter((c) => c.type === 'mod-obj' && (c as { id: string }).id === ids.label)
      .flatMap(
        (c) => (c as unknown as { operations: Array<{ attr: string; val: unknown }> }).operations,
      );
    const val = (a: string) => ops.find((o) => o.attr === a)?.val;
    expect(val('layoutItemHSizing')).toBe('fill');
    expect(val('growType')).toBe('auto-height');
  });
});
