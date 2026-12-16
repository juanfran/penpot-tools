/** Penpot's align / distribute (`common/geom/align.cljc`, `workspace.cljs` align-objects). */
import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, rect, roundTrip, seed } from './test-helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const a = rect({
    name: 'A',
    x: 10,
    y: 10,
    width: 50,
    height: 20,
    parentId: board.id,
    frameId: board.id,
  });
  const b = rect({
    name: 'B',
    x: 100,
    y: 60,
    width: 30,
    height: 40,
    parentId: board.id,
    frameId: board.id,
  });
  const c = rect({
    name: 'C',
    x: 300,
    y: 150,
    width: 20,
    height: 20,
    parentId: board.id,
    frameId: board.id,
  });
  const row = frame({
    name: 'Row',
    x: 0,
    y: 400,
    width: 300,
    height: 50,
    layout: 'flex',
    layoutFlexDir: 'row',
  });
  const item = rect({
    name: 'Item',
    x: 0,
    y: 400,
    width: 20,
    height: 20,
    parentId: row.id,
    frameId: row.id,
  });
  seed(f, p, [board, a, b, c, row, item]);
  return { f, p, board, a, b, c, row, item };
}
const x = (post: any, p: any, id: any) => obj(post, p, id).selrect.x;
const y = (post: any, p: any, id: any) => obj(post, p, id).selrect.y;

describe('align', () => {
  it('several layers align to the box around them', () => {
    const s = scene();
    const ids = [s.a.id, s.b.id, s.c.id];
    const right = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'align', ids, to: 'right' }] }),
    );
    expect([s.a, s.b, s.c].map((r) => x(right, s.p, r.id) + Number(r.width))).toEqual([
      320, 320, 320,
    ]);
    const mid = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'align', ids, to: 'vcenter' }] }),
    );
    // box 10..170: centre 90
    expect([s.a, s.b, s.c].map((r) => y(mid, s.p, r.id) + Number(r.height) / 2)).toEqual([
      90, 90, 90,
    ]);
    expect(x(mid, s.p, s.a.id)).toBe(10);
  });

  it('one layer aligns to its parent; one on the page is refused', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'align', ids: s.b.id, to: 'hcenter' }] }),
    );
    expect(x(post, s.p, s.b.id)).toBe(185);
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'align', ids: s.board.id, to: 'left' }] }),
    ).toThrow(/is on the page, not in a board or group/);
  });

  it('a flex item the layout places stays, warned', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'align', ids: [s.item.id, s.a.id], to: 'top' }],
    });
    expect(plan.warnings.join('\n')).toMatch(/"Item".*placed by a flex \/ grid layout/);
    const post = roundTrip(s.f, plan);
    expect(y(post, s.p, s.item.id)).toBe(400);
    expect(y(post, s.p, s.a.id)).toBe(10);
  });
});

describe('distribute', () => {
  it('equal space between 3+ layers, the outermost stay', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'distribute', ids: [s.c.id, s.a.id, s.b.id], axis: 'horizontal' }],
      }),
    );
    // 10..320 = 310, sizes 50+30+20 = 100: 105 between
    expect(x(post, s.p, s.a.id)).toBe(10);
    expect(x(post, s.p, s.b.id)).toBe(165);
    expect(x(post, s.p, s.c.id)).toBe(300);
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'distribute', ids: [s.a.id, s.b.id], axis: 'vertical' }],
      }),
    ).toThrow(/at least 3 layers/);
  });
});
