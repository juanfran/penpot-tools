/**
 * Penpot draws an image fill covering its box ("xMidYMid slice") when
 * `keepAspectRatio` is set and stretched over it ("none") when not. The
 * read-back prints that as `background-size: cover` / `100% 100%`, and a
 * patch that switches between the two switches the stored flag.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

const IMAGE = '0b5c7b4a-0000-4000-8000-00000000000a';

function scene(keepAspectRatio: boolean) {
  const file = makeFile();
  const board = frame({ id: uuid(), name: 'Board', x: 0, y: 0, width: 400, height: 200 });
  const photo = rect({
    id: uuid(),
    name: 'Photo',
    x: 20,
    y: 20,
    width: 300,
    height: 100,
    parentId: board.id,
    frameId: board.id,
    fills: [
      {
        fillImage: { id: IMAGE, width: 100, height: 100, mtype: 'image/png', keepAspectRatio },
        fillOpacity: 1,
      },
    ],
  });
  seed(file, file.pageId, [board, photo]);
  return { file, photo: photo.id as Uuid };
}

const plan = (file: ReturnType<typeof makeFile>, markup: string) =>
  planMarkupPatch({ file, pageId: file.pageId, target: 'page', markup, measureText: sameSizeText });

const keepOf = (file: ReturnType<typeof makeFile>, id: Uuid) =>
  (
    (pageObjects(file, file.pageId)[id] as Record<string, unknown>)['fills'] as Array<{
      fillImage: { keepAspectRatio: boolean };
    }>
  )[0]!.fillImage.keepAspectRatio;

describe('image fill size in patch mode', () => {
  it.each([
    [false, '100% 100%'],
    [true, 'cover'],
  ])(
    'keepAspectRatio %s reads back as %s and an unchanged round trip writes nothing',
    async (keep, size) => {
      const { file } = scene(keep);
      const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
      expect(markup).toContain(`background-size:${size}`);
      expect((await plan(file, markup)).changes).toEqual([]);
    },
  );

  it('switching 100% 100% → cover sets keepAspectRatio, and back', async () => {
    const { file, photo } = scene(false);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await plan(
      file,
      markup.replace('background-size:100% 100%', 'background-size:cover'),
    );
    expect(p.warnings.join('\n')).not.toMatch(/background-size/);
    applyChanges(file, p.changes);
    expect(keepOf(file, photo)).toBe(true);

    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    const back = await plan(
      file,
      again.replace('background-size:cover', 'background-size:100% 100%'),
    );
    applyChanges(file, back.changes);
    expect(keepOf(file, photo)).toBe(false);
  });

  it('another size is warned and leaves the fill as it is', async () => {
    const { file } = scene(true);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await plan(file, markup.replace('background-size:cover', 'background-size:contain'));
    expect(p.changes).toEqual([]);
    expect(p.warnings.join('\n')).toContain('background-size ignored');
  });
});
