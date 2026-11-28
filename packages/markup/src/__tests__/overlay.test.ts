/**
 * A patch moves only what the edit affects. Regression: editing a text
 * outside an absolutely positioned overlay resized a vertical-line path
 * inside it (the converter writes that line's svg wider than the stored
 * 0.01px box, and the unchanged width was read as an edit).
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Change } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { descendants, pageObjects } from '../shapes.ts';
import { toEditableMarkup } from '../serialize.ts';
import { charWidthText } from './helpers.ts';

const HTML = `<div data-name="Screen" style="width:800px;height:500px;display:flex;font-family:Inter;position:relative">
  <div data-name="Nav" style="width:200px;display:flex;flex-direction:column;gap:4px;padding:16px">
    <div data-name="Item" style="font-size:14px">Overview</div>
    <div data-name="Item 2" style="font-size:14px">Flags</div>
  </div>
  <div data-name="Modal" style="position:absolute;left:300px;top:150px;width:300px;background:#ffffff;padding:20px;display:flex;flex-direction:column;gap:12px">
    <div data-name="Header" style="display:flex;align-items:center;gap:10px">
      <div data-name="Icon wrap" style="width:36px;height:36px;display:flex;align-items:center;justify-content:center;background:#fde8e8">
        <svg data-name="Icon warn" width="18" height="18" viewBox="0 0 18 18"><path d="M9 2l8 14H1z" fill="none" stroke="#d64545" stroke-width="1.6"/><path d="M9 7v4M9 13v1" stroke="#d64545" stroke-width="1.6"/></svg>
      </div>
      <div data-name="Title" style="font-size:17px;font-weight:700">Raise rollout?</div>
    </div>
  </div>
</div>`;

describe('patching outside an absolute overlay', () => {
  it('writes nothing inside the overlay (zero-width svg line included)', async () => {
    const file = makeFile();
    const imp = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: HTML,
      position: { x: 0, y: 0 },
    });
    applyChanges(file, imp.changes);
    const root = imp.rootIds[0]!;
    const objects = pageObjects(file, file.pageId);
    const modal = Object.values(objects).find((o) => o.name === 'Modal')!;
    const inside = new Set([modal.id, ...descendants(objects, modal.id)]);
    // the case: a line with no width, drawn by the converter in a wider svg box
    const line = [...inside].find(
      (id) => objects[id]!.type === 'path' && (objects[id]!['selrect'] as any).width < 1,
    );
    expect(line).toBeDefined();
    const markup = await toEditableMarkup(file, [root], { pageId: file.pageId, legend: false });
    expect(
      (
        await planMarkupPatch({
          file,
          pageId: file.pageId,
          target: root,
          markup,
          measureText: charWidthText,
        })
      ).changes,
    ).toEqual([]);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: root,
      markup: markup.replace('>Overview<', '>Dashboard overview<'),
      measureText: charWidthText,
    });
    const touched = plan.changes
      .filter((c) => c.type === 'mod-obj' || c.type === 'reg-objects')
      .flatMap((c) =>
        (c as Change & { id?: string; shapes?: string[] }).id
          ? [(c as any).id]
          : ((c as any).shapes ?? []),
      );
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter((id: string) => inside.has(id as never))).toEqual([]);
  });
});
