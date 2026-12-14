import { describe, expect, it } from 'vitest';
import { planPages } from './pages.ts';
import { frame, makeFile, rect, roundTrip, seed } from '../ops/test-helpers.ts';
import type { Uuid } from '../types.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 100, y: 50, width: 400, height: 300 });
  const r = rect({ name: 'r', x: 0, y: 0, width: 10, height: 10 });
  seed(f, p, [board, r]);
  let n = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` as Uuid;
  return { f, p, board, r, newId };
}
const guides = (f: any, p: Uuid) => f.data.pagesIndex[p].guides ?? {};

describe('page guides', () => {
  it('add-guide: free (page coordinate) and on a board (relative to its edge, stored absolute)', () => {
    const s = scene();
    const plan = planPages(
      s.f,
      [
        { op: 'add-guide', pageId: s.p, axis: 'x', position: 40 },
        {
          op: 'add-guide',
          pageId: s.p,
          axis: 'y',
          position: 24,
          board: s.board.id,
          color: '#FF00AA',
        },
      ],
      { newId: s.newId },
    );
    const post = roundTrip(s.f, plan);
    const g = Object.values(guides(post, s.p)) as any[];
    expect(g).toEqual([
      { id: g[0].id, axis: 'x', position: 40 },
      { id: g[1].id, axis: 'y', position: 74, frameId: s.board.id, color: '#FF00AA' },
    ]);
    expect(plan.changes.map((c) => c.type)).toEqual(['set-guide', 'set-guide']);
    expect(plan.summaries[1]).toMatch(
      /horizontal guide .* of board "Board" at 24 from its top edge \(page y = 74\)/,
    );
  });

  it('update-guide moves it (relative to its board) and recolours; remove-guide by id, board or all', () => {
    const s = scene();
    const page = s.f.data.pagesIndex[s.p] as any;
    const a = '00000000-0000-4000-8000-0000000000aa';
    const b = '00000000-0000-4000-8000-0000000000bb';
    page.guides = {
      [a]: { id: a, axis: 'x', position: 150, frameId: s.board.id },
      [b]: { id: b, axis: 'y', position: 10 },
    };
    const up = planPages(s.f, [
      { op: 'update-guide', pageId: s.p, id: a as Uuid, position: 0, color: '#00FF00' },
    ]);
    expect(guides(roundTrip(s.f, up), s.p)[a]).toEqual({
      id: a,
      axis: 'x',
      position: 100,
      frameId: s.board.id,
      color: '#00FF00',
    });
    const byBoard = planPages(s.f, [{ op: 'remove-guide', pageId: s.p, board: s.board.id }]);
    expect(Object.keys(guides(roundTrip(s.f, byBoard), s.p))).toEqual([b]);
    const all = planPages(s.f, [{ op: 'remove-guide', pageId: s.p, all: true }]);
    expect(guides(roundTrip(s.f, all), s.p)).toEqual({});
    expect(() => planPages(s.f, [{ op: 'remove-guide', pageId: s.p }])).toThrow(
      /exactly one of id, board/,
    );
    expect(() =>
      planPages(s.f, [{ op: 'update-guide', pageId: s.p, id: 'nope' as Uuid, position: 1 }]),
    ).toThrow(/guide nope not found/);
  });

  it('refuses a board that is not a board and a bad axis', () => {
    const s = scene();
    expect(() =>
      planPages(s.f, [{ op: 'add-guide', pageId: s.p, axis: 'x', position: 1, board: s.r.id }]),
    ).toThrow(/is not a board/);
    expect(() =>
      planPages(s.f, [{ op: 'add-guide', pageId: s.p, axis: 'z' as never, position: 1 }]),
    ).toThrow(/axis: expected 'x'/);
  });
});

describe('page / file plugin data', () => {
  it('sets, changes and removes keys on the page and the file; unchanged keys write nothing', () => {
    const s = scene();
    // removing a key leaves its namespace map (Penpot's `dissoc`): start with it so undo is exact
    (s.f.data.pagesIndex[s.p] as any).pluginData = { 'my-plugin': {} };
    (s.f.data as any).pluginData = { shared: {} };
    const plan = planPages(s.f, [
      { op: 'set-plugin-data', pageId: s.p, pluginData: { 'my-plugin': { a: '1', b: '{"x":2}' } } },
      { op: 'set-plugin-data', scope: 'file', pluginData: { shared: { theme: 'dark' } } },
    ]);
    const post = roundTrip(s.f, plan);
    expect((post.data.pagesIndex[s.p] as any).pluginData).toEqual({
      'my-plugin': { a: '1', b: '{"x":2}' },
    });
    expect((post.data as any).pluginData).toEqual({ shared: { theme: 'dark' } });
    const again = planPages(post, [
      { op: 'set-plugin-data', pageId: s.p, pluginData: { 'my-plugin': { a: '1', b: null } } },
    ]);
    expect(again.changes).toHaveLength(1);
    expect((roundTrip(post, again).data.pagesIndex[s.p] as any).pluginData).toEqual({
      'my-plugin': { a: '1' },
    });
  });

  it('refuses non-string values and odd namespaces', () => {
    const s = scene();
    expect(() =>
      planPages(s.f, [
        { op: 'set-plugin-data', pageId: s.p, pluginData: { p: { a: 1 as never } } },
      ]),
    ).toThrow(/expected a string \(plugin data stores strings/);
    expect(() =>
      planPages(s.f, [{ op: 'set-plugin-data', pageId: s.p, pluginData: { 'a b': { a: 'x' } } }]),
    ).toThrow(/keyword-like/);
  });
});
