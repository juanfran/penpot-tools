import { describe, expect, it } from 'vitest';
import { checkPreconditions, type Uuid } from '@penpot-tools/penpot-edit';
import { rect, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { cardFile } from './helpers.ts';

const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;

describe('planMarkupImport preconditions', () => {
  it('appended layers never rely on the parent children list: a shape drawn meanwhile does not refuse it', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: '<div data-name="New" style="width:50px;height:50px;background:red"></div>',
      build: { autoLoadFonts: false },
    });
    const root = plan.preconditions.find((p) => p.shapeId === ROOT)!;
    expect(root.attrs).not.toContain('shapes');
    // the user draws a rectangle on the page before the write is sent
    const drawn = structuredClone(file);
    seed(drawn, file.pageId, [rect({ name: 'Drawn', x: 900, y: 900 })]);
    expect(checkPreconditions(drawn, plan.preconditions)).toEqual([]);
  });

  it('a given slot (index / above / below) still relies on it', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      index: 0,
      markup: '<div data-name="New" style="width:50px;height:50px;background:red"></div>',
      build: { autoLoadFonts: false },
    });
    expect(plan.preconditions.find((p) => p.shapeId === ROOT)!.attrs).toContain('shapes');
  });
});
