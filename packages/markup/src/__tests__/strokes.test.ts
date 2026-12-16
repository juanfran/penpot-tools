/**
 * Several strokes on one layer (designer report 4.3: a patch wrote only the
 * first). CSS shows the first; `data-strokes` lists the others, and a patch
 * or an import writes every one of them.
 */
import { describe, expect, it } from 'vitest';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import type { Change } from '@penpot-tools/penpot-model';
import { planMarkupImport } from '../import.ts';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { frame, rect, sameSizeText, text, uuid } from './helpers.ts';

type Rec = Record<string, unknown>;

const INNER = {
  strokeColor: '#ff0000',
  strokeOpacity: 1,
  strokeWidth: 2,
  strokeAlignment: 'inner',
  strokeStyle: 'solid',
};
const CENTER = {
  strokeColor: '#00ff00',
  strokeOpacity: 1,
  strokeWidth: 4,
  strokeAlignment: 'center',
  strokeStyle: 'dashed',
  strokeColorRefId: '11111111-1111-1111-1111-111111111111',
  strokeColorRefFile: '22222222-2222-2222-2222-222222222222',
};
const OUTER = {
  strokeColor: '#0000ff',
  strokeOpacity: 0.5,
  strokeWidth: 6,
  strokeAlignment: 'outer',
  strokeStyle: 'solid',
};

function fileWith(strokes: Rec[]) {
  const file = makeFile();
  const ids = { b: uuid(), r: uuid() };
  seed(file, file.pageId, [
    frame({ id: ids.b, name: 'B', x: 0, y: 0, width: 300, height: 200 }),
    rect({
      id: ids.r,
      name: 'R',
      x: 10,
      y: 10,
      width: 100,
      height: 50,
      parentId: ids.b,
      frameId: ids.b,
      strokes,
    } as never),
  ]);
  return { file, ids };
}

async function patch(strokes: Rec[], edit: (tag: string) => string) {
  const { file, ids } = fileWith(strokes);
  const m = await toEditableMarkup(file, [ids.b], { pageId: file.pageId });
  const tag = new RegExp(`<div data-id="${ids.r}"[^>]*>`).exec(m)![0];
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: ids.b,
    markup: m.replace(tag, edit(tag)),
    measureText: sameSizeText,
  });
  return { plan, tag, ids };
}

const strokesSet = (changes: readonly Change[], id: string): Rec[] | undefined => {
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] !== 'mod-obj' || c['id'] !== id) continue;
    for (const op of c['operations'] as Rec[])
      if (op['attr'] === 'strokes') return op['val'] as Rec[];
  }
  return undefined;
};

describe('data-strokes', () => {
  it('lists the strokes after the first; sent back unchanged it writes nothing', async () => {
    const { plan, tag } = await patch([INNER, CENTER, OUTER], (t) => t);
    expect(tag).toContain('border:2px solid #ff0000');
    expect(tag).toContain(
      'data-strokes="center 4px dashed #00ff00, outer 6px solid rgba(0, 0, 255, 0.5)"',
    );
    expect(plan.changes).toHaveLength(0);
  });

  it('one stroke: no data-strokes', async () => {
    const { tag } = await patch([INNER], (t) => t);
    expect(tag).not.toContain('data-strokes');
  });

  it('a changed entry is written; an unchanged one is kept as stored (library colour)', async () => {
    const { plan, ids } = await patch([INNER, CENTER, OUTER], (t) =>
      t.replace('outer 6px solid rgba(0, 0, 255, 0.5)', 'outer 8px dotted #000'),
    );
    expect(strokesSet(plan.changes, ids.r)).toEqual([
      INNER,
      CENTER,
      {
        strokeAlignment: 'outer',
        strokeWidth: 8,
        strokeStyle: 'dotted',
        strokeColor: '#000000',
        strokeOpacity: 1,
      },
    ]);
  });

  it('a removed entry removes its stroke; a border edit keeps the others', async () => {
    const { plan, ids } = await patch([INNER, CENTER, OUTER], (t) =>
      t
        .replace('center 4px dashed #00ff00, ', '')
        .replace('border:2px solid #ff0000', 'border:3px solid #ff0000'),
    );
    expect(strokesSet(plan.changes, ids.r)).toEqual([{ ...INNER, strokeWidth: 3 }, OUTER]);
  });

  it('adds strokes to a layer with one, gradients and path caps included', async () => {
    const { plan, ids } = await patch([INNER], (t) =>
      t.replace(
        'data-name="R"',
        'data-name="R" data-strokes="outer 4px linear-gradient(90deg, #6911d4, rgba(105, 17, 212, 0)), center 1px #000 cap-end:triangle-arrow"',
      ),
    );
    const out = strokesSet(plan.changes, ids.r)!;
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual(INNER);
    const g = out[1]!['strokeColorGradient'] as Rec;
    expect(g['stops']).toEqual([
      { color: '#6911d4', opacity: 1, offset: 0 },
      { color: '#6911d4', opacity: 0, offset: 1 },
    ]);
    expect(out[2]).toMatchObject({ strokeAlignment: 'center', strokeCapEnd: 'triangle-arrow' });
  });

  it('refuses an entry it cannot read, naming what is wrong', async () => {
    await expect(
      patch([INNER], (t) => t.replace('data-name="R"', 'data-name="R" data-strokes="wide 2px"')),
    ).rejects.toThrow(MarkupError);
  });

  it('a new element of a patch and an import take them too', async () => {
    const { file, ids } = fileWith([]);
    const m = await toEditableMarkup(file, [ids.b], { pageId: file.pageId });
    const added = m.replace(
      /<\/div>\s*$/,
      '<div data-name="New" data-strokes="outer 4px solid #000" style="position:absolute;left:0;top:0;width:20px;height:20px;border:1px solid #f00"></div></div>',
    );
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.b,
      markup: added,
      measureText: sameSizeText,
    });
    const add = (plan.changes as unknown as Rec[]).find(
      (c) => c['type'] === 'add-obj' && (c['obj'] as Rec)['name'] === 'New',
    )!;
    expect(((add['obj'] as Rec)['strokes'] as Rec[]).map((s) => s['strokeAlignment'])).toEqual([
      'inner',
      'outer',
    ]);

    const imp = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup:
        '<div data-name="Imported" data-strokes="center 2px dashed #00ff00, outer 6px solid rgba(0, 0, 255, 0.5)" style="width:100px;height:50px;border:2px solid #ff0000"></div>',
      build: { autoLoadFonts: false },
    });
    const obj = (imp.changes as unknown as Rec[]).find((c) => c['type'] === 'add-obj')![
      'obj'
    ] as Rec;
    expect(obj['strokes']).toEqual([
      INNER,
      {
        strokeAlignment: 'center',
        strokeStyle: 'dashed',
        strokeWidth: 2,
        strokeColor: '#00ff00',
        strokeOpacity: 1,
      },
      OUTER,
    ]);
  });
});

// verifier B5 F4: `outline` in a patch was "skipped (no Penpot equivalent)"
// with a data-strokes example in #000, while the import makes it an outer
// stroke. A patch now maps it as the import does.
describe('outline in a patch', () => {
  const RED_OUTER = {
    strokeAlignment: 'outer',
    strokeWidth: 2,
    strokeStyle: 'solid',
    strokeColor: '#ff0000',
    strokeOpacity: 1,
  };
  const addStyle = (decl: string) => (t: string) => t.replace('style="', `style="${decl};`);

  it('no stroke: the outline is the first stroke, outer, in the colour sent; re-read it writes nothing', async () => {
    const { plan, ids } = await patch([], addStyle('outline:2px solid #f00'));
    expect(strokesSet(plan.changes, ids.r)).toEqual([RED_OUTER]);
    expect(plan.warnings.join('\n')).not.toMatch(/no Penpot equivalent|outline/);
    // read back as Penpot stores it (the first outer stroke is a ring)
    const stored = await patch([RED_OUTER], (t) => t);
    expect(stored.tag).toContain('box-shadow:0 0 0 2px #ff0000');
    expect(stored.plan.changes).toHaveLength(0);
  });

  it('after a border: border inner first, outline outer next (data-strokes in the read-back)', async () => {
    const { plan, ids } = await patch([INNER, OUTER], addStyle('outline:2px solid #f00'));
    expect(strokesSet(plan.changes, ids.r)).toEqual([INNER, RED_OUTER, OUTER]);
  });

  it('as the import: same strokes for the same CSS', async () => {
    const { file } = fileWith([]);
    const imp = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup:
        '<div data-name="I" style="width:100px;height:50px;border:2px solid #ff0000;outline:2px solid #f00"></div>',
      build: { autoLoadFonts: false },
    });
    const obj = (imp.changes as unknown as Rec[]).find((c) => c['type'] === 'add-obj')![
      'obj'
    ] as Rec;
    const { plan, ids } = await patch([INNER], addStyle('outline:2px solid #f00'));
    expect(strokesSet(plan.changes, ids.r)).toEqual(obj['strokes']);
  });

  it('longhands, currentColor and an offset (warned, drawn on the edge)', async () => {
    const { plan, ids } = await patch(
      [],
      addStyle('color:#0000ff;outline-style:dashed;outline-width:3px;outline-offset:4px'),
    );
    expect(strokesSet(plan.changes, ids.r)).toEqual([
      {
        strokeAlignment: 'outer',
        strokeWidth: 3,
        strokeStyle: 'dashed',
        strokeColor: '#0000ff',
        strokeOpacity: 1,
      },
    ]);
    expect(plan.warnings.join('\n')).toContain(
      'outline-offset 4px is not supported; outline drawn on the edge',
    );
  });

  it('with data-strokes edited in the same patch: border, outline, then the entries', async () => {
    const { plan, ids } = await patch([INNER, OUTER], (t) =>
      addStyle('outline:2px solid #f00')(
        t.replace('outer 6px solid rgba(0, 0, 255, 0.5)', 'outer 8px dotted #000'),
      ),
    );
    expect(strokesSet(plan.changes, ids.r)).toEqual([
      INNER,
      RED_OUTER,
      {
        strokeAlignment: 'outer',
        strokeWidth: 8,
        strokeStyle: 'dotted',
        strokeColor: '#000000',
        strokeOpacity: 1,
      },
    ]);
  });

  it('on a text: skipped, warned with what was sent (a text stroke follows its letters)', async () => {
    const file = makeFile();
    const b = uuid();
    const t = uuid();
    seed(file, file.pageId, [
      frame({ id: b, name: 'B', x: 0, y: 0, width: 300, height: 200 }),
      text({ id: t, name: 'T', x: 10, y: 10, parentId: b, frameId: b, text: 'Hi' }),
    ]);
    const m = await toEditableMarkup(file, [b], { pageId: file.pageId });
    const tag = new RegExp(`<[a-z]+ data-id="${t}"[^>]*>`).exec(m)![0];
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: b,
      markup: m.replace(tag, tag.replace('style="', 'style="outline:2px solid #f00;')),
      measureText: sameSizeText,
    });
    expect(strokesSet(plan.changes, t)).toBeUndefined();
    expect(plan.warnings.join('\n')).toContain(
      "outline: 2px solid #f00 skipped: a text's stroke follows its letters in Penpot, not its box",
    );
  });

  it('outline:none or 0 adds nothing', async () => {
    const { plan, ids } = await patch([INNER], addStyle('outline:none'));
    expect(strokesSet(plan.changes, ids.r)).toBeUndefined();
  });
});
