import { describe, expect, it } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, rootIdOf } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const HTML = `<div data-name="Promo" style="display:flex;flex-direction:column;gap:8px;padding:16px;width:240px;background:#fff7e6;border-radius:12px">
  <p style="font-size:18px;font-weight:700;color:#3b2a14">Weekend offer</p>
  <p style="font-size:13px;color:#6b5a44">Two coffees for one</p>
</div>`;

describe('planMarkupImport', () => {
  it('creates a new board on top, right of the existing content', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: HTML,
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const objects = pageObjects(post, file.pageId);
    const root = objects[rootIdOf(objects)]!;
    const board = objects[plan.rootIds[0]!]!;
    expect(board).toMatchObject({ type: 'frame', name: 'Promo', x: 800, y: 100 });
    expect((root['shapes'] as string[]).at(-1)).toBe(board.id);
    expect(plan.diff.filter((d) => d.kind === 'created').length).toBeGreaterThanOrEqual(2);
    expect(plan.inverse.some((c) => c.type === 'del-obj')).toBe(true);
  });

  it('the imported board reads back as editable markup that round-trips', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: HTML,
      position: { x: 0, y: 600 },
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const markup = await toEditableMarkup(post, plan.rootIds, { pageId: file.pageId });
    expect(markup).toContain('Weekend offer');
    const again = await planMarkupPatch({
      file: post,
      pageId: file.pageId,
      target: plan.rootIds[0]!,
      markup,
      measureText: sameSizeText,
    });
    expect(again.changes).toEqual([]);
  });
});
