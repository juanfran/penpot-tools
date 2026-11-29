/**
 * `position:fixed` in a board without layout: Penpot has no viewport, so the
 * element lands where `position:absolute` puts it in the board (warned), in
 * import and in patch alike.
 */
import { describe, expect, it } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const badge = (pos: string) =>
  `<div data-name="Badge" style="position:${pos};right:0;bottom:0;width:20px;height:20px;background:#ff0000"></div>`;

describe('position:fixed in a board without layout', () => {
  it('import: placed as absolute in the board, warned', async () => {
    const at = async (pos: string) => {
      const { file, ids } = cardFile();
      const plan = await planMarkupImport({
        file,
        pageId: file.pageId,
        parentId: ids.free,
        markup: badge(pos),
        build: { autoLoadFonts: false },
      });
      const s = Object.values(pageObjects(simulate(file, plan.changes).post, file.pageId)).find(
        (o) => o['name'] === 'Badge',
      )!;
      return { box: [s['x'], s['y'], s['parentId'] === ids.free], warnings: plan.warnings };
    };
    const abs = await at('absolute');
    const fixed = await at('fixed');
    expect(fixed.box).toEqual(abs.box);
    expect(fixed.warnings.join('\n')).toContain(
      'position:fixed in a board without layout: placed as position:absolute in the board',
    );
  });

  it('patch: placed as absolute in the board, warned', async () => {
    const at = async (pos: string) => {
      const { file, ids } = cardFile();
      const m = await toEditableMarkup(file, [ids.free], { pageId: file.pageId });
      const re = new RegExp(`(<div data-id="${ids.dot}"[^>]*></div>)`);
      const plan = await planMarkupPatch({
        file,
        pageId: file.pageId,
        target: ids.free,
        markup: m.replace(re, `$1${badge(pos)}`),
        measureText: sameSizeText,
      });
      const s = Object.values(pageObjects(simulate(file, plan.changes).post, file.pageId)).find(
        (o) => o['name'] === 'Badge',
      )!;
      return { box: [s['x'], s['y'], s['parentId'] === ids.free], warnings: plan.warnings };
    };
    const abs = await at('absolute');
    const fixed = await at('fixed');
    expect(abs.box.slice(0, 2)).toEqual([680, 280]);
    expect(fixed.box).toEqual(abs.box);
    expect(fixed.warnings.join('\n')).toContain(
      'position:fixed in a board without layout: placed as position:absolute in the board',
    );
  });
});
