/**
 * Booleans and masks in the editable markup: `data-bool` (the operation) and
 * `data-mask` (a masked group) are shown, an unchanged round trip writes
 * nothing, and changing them is a type change / mask / unmask.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planEdit, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { modsOf, sameSizeText } from './helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const inB = { parentId: board.id, frameId: board.id };
  const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];
  const a = rect({
    name: 'A',
    ...inB,
    x: 10,
    y: 10,
    width: 100,
    height: 100,
    fills: fill('#ff0000'),
  } as never);
  const b = rect({
    name: 'B',
    ...inB,
    x: 60,
    y: 60,
    width: 100,
    height: 100,
    fills: fill('#00ff00'),
  } as never);
  const c = rect({ name: 'C', ...inB, x: 200, y: 10, width: 50, height: 50 } as never);
  const d = rect({
    name: 'D',
    ...inB,
    x: 220,
    y: 30,
    width: 100,
    height: 100,
    fills: fill('#0000ff'),
  } as never);
  seed(f, p, [board, a, b, c, d]);
  const made = planEdit(f, {
    pageId: p,
    ops: [
      { op: 'boolean', ids: [a.id, b.id], type: 'difference' },
      { op: 'mask', ids: [c.id, d.id] },
    ],
  });
  applyChanges(f, made.changes);
  const bool = made.results[0]!.created[0]!;
  const mask = made.results[1]!.created[0]!;
  return { f, p, board, bool, mask, a };
}

async function patch(f: ReplicaFile, p: Uuid, board: Uuid, markup: string) {
  return planMarkupPatch({ file: f, pageId: p, target: board, markup, measureText: sameSizeText });
}

describe('booleans and masks in the editable markup', () => {
  it('shows data-bool and data-mask; an unchanged round trip writes nothing', async () => {
    const s = scene();
    const m = await toEditableMarkup(s.f, [s.board.id], { pageId: s.p });
    expect(m).toMatch(
      new RegExp(`data-id="${s.bool}" data-type="bool"[^>]* data-bool="difference"`),
    );
    expect(m).toMatch(new RegExp(`data-id="${s.mask}" data-type="group"[^>]* data-mask[ >]`));
    // the bool's children are drawn as its path, not listed
    expect(m).not.toContain(s.a.id);
    expect((await patch(s.f, s.p, s.board.id, m)).changes).toEqual([]);
  });

  it('a new data-bool changes the operation, and the content follows', async () => {
    const s = scene();
    const m = await toEditableMarkup(s.f, [s.board.id], { pageId: s.p });
    const plan = await patch(
      s.f,
      s.p,
      s.board.id,
      m.replace('data-bool="difference"', 'data-bool="union"'),
    );
    expect(modsOf(plan.changes, s.bool)).toEqual(['boolType']);
    expect(plan.changes.find((c) => c.type === 'reg-objects')).toMatchObject({
      shapes: expect.arrayContaining([s.bool]),
    });
    const post = structuredClone(s.f);
    applyChanges(post, plan.changes);
    const b = post.data.pagesIndex[s.p]!.objects[s.bool] as unknown as Record<string, any>;
    expect(b.selrect).toMatchObject({ x: 10, y: 10, width: 150, height: 150 });
    const bad = m.replace('data-bool="difference"', 'data-bool="xor"');
    await expect(patch(s.f, s.p, s.board.id, bad)).rejects.toThrow(/data-bool must be one of/);
  });

  it('removing data-mask unmasks the group (its box: every child again)', async () => {
    const s = scene();
    const m = await toEditableMarkup(s.f, [s.board.id], { pageId: s.p });
    const plan = await patch(s.f, s.p, s.board.id, m.replace(' data-mask ', ' '));
    expect(modsOf(plan.changes, s.mask)).toEqual(['maskedGroup']);
    const post = structuredClone(s.f);
    applyChanges(post, plan.changes);
    const g = post.data.pagesIndex[s.p]!.objects[s.mask] as unknown as Record<string, any>;
    expect(g.maskedGroup).toBeUndefined();
    expect(g).toMatchObject({ x: 200, y: 10, width: 120, height: 120 });
  });

  it('adding data-mask masks the group as the mask op does (mask geometry, scale constraints)', async () => {
    const s = scene();
    const un = planEdit(s.f, { pageId: s.p, ops: [{ op: 'unmask', ids: s.mask }] });
    applyChanges(s.f, un.changes);
    const m = await toEditableMarkup(s.f, [s.board.id], { pageId: s.p });
    expect(m).not.toMatch(/data-mask[ >]/);
    const masked = m.replace(
      new RegExp(`(data-id="${s.mask}" data-type="group" data-name="Mask")`),
      '$1 data-mask',
    );
    const plan = await patch(s.f, s.p, s.board.id, masked);
    const post = structuredClone(s.f);
    applyChanges(post, plan.changes);
    const objs = post.data.pagesIndex[s.p]!.objects as unknown as Record<string, any>;
    const g = objs[s.mask];
    expect(g).toMatchObject({ maskedGroup: true, x: 200, y: 10, width: 50, height: 50 });
    expect(g.selrect).toEqual(objs[g.shapes[0]].selrect);
    for (const k of g.shapes)
      expect(objs[k]).toMatchObject({ constraintsH: 'scale', constraintsV: 'scale' });
  });
});
