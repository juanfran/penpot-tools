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

  it('board by name or path (as the other ops take a layer); ambiguous and missing refused with the boards', () => {
    const s = scene();
    const screen = frame({ name: 'Screen', x: 600, y: 0, width: 400, height: 400 });
    const card = frame({
      name: 'Board',
      x: 620,
      y: 30,
      width: 100,
      height: 100,
      parentId: screen.id,
      frameId: screen.id,
    });
    seed(s.f, s.p, [screen, card]);
    const one = planPages(s.f, [
      { op: 'add-guide', pageId: s.p, axis: 'y', position: 10, board: 'Screen' },
    ]);
    expect(Object.values(guides(roundTrip(s.f, one), s.p))).toEqual([
      expect.objectContaining({ frameId: screen.id, position: 10 }),
    ]);
    const byPath = planPages(s.f, [
      { op: 'add-guide', pageId: s.p, axis: 'y', position: 10, board: 'Screen / Board' },
    ]);
    expect(Object.values(guides(roundTrip(s.f, byPath), s.p))).toEqual([
      expect.objectContaining({ frameId: card.id, position: 40 }),
    ]);
    // two boards are named "Board": refused, both listed with their paths and ids
    expect(() =>
      planPages(s.f, [{ op: 'add-guide', pageId: s.p, axis: 'y', position: 1, board: 'Board' }]),
    ).toThrow(
      new RegExp(
        `board "Board": 2 boards match .*"Board" ${s.board.id}.*"Screen / Board" ${card.id}`,
      ),
    );
    expect(() =>
      planPages(s.f, [{ op: 'add-guide', pageId: s.p, axis: 'y', position: 1, board: 'Nope' }]),
    ).toThrow(/board "Nope" not found on page "Page 1" \(boards: /);
    // a layer of that name that is no board says so
    expect(() =>
      planPages(s.f, [{ op: 'add-guide', pageId: s.p, axis: 'y', position: 1, board: 'r' }]),
    ).toThrow(new RegExp(`board: "r" ${s.r.id} is not a board \\(a rect\\)`));
    // remove-guide {board} takes a name too
    const page = s.f.data.pagesIndex[s.p] as any;
    const a = '00000000-0000-4000-8000-0000000000aa';
    page.guides = { [a]: { id: a, axis: 'x', position: 650, frameId: screen.id } };
    const rm = planPages(s.f, [{ op: 'remove-guide', pageId: s.p, board: 'Screen' }]);
    expect(guides(roundTrip(s.f, rm), s.p)).toEqual({});
  });
});

describe('page / file / library plugin data', () => {
  it('sets, changes and removes keys on the page and the file; unchanged keys write nothing', () => {
    const s = scene();
    // removing a key leaves its namespace map (Penpot's `dissoc`): start with it so undo is exact
    (s.f.data.pagesIndex[s.p] as any).pluginData = { 'shared/my-plugin': {} };
    (s.f.data as any).pluginData = { 'shared/team': {} };
    const plan = planPages(s.f, [
      { op: 'set-plugin-data', pageId: s.p, pluginData: { 'my-plugin': { a: '1', b: '{"x":2}' } } },
      { op: 'set-plugin-data', scope: 'file', pluginData: { team: { theme: 'dark' } } },
    ]);
    const post = roundTrip(s.f, plan);
    expect((post.data.pagesIndex[s.p] as any).pluginData).toEqual({
      'shared/my-plugin': { a: '1', b: '{"x":2}' },
    });
    expect((post.data as any).pluginData).toEqual({ 'shared/team': { theme: 'dark' } });
    const again = planPages(post, [
      { op: 'set-plugin-data', pageId: s.p, pluginData: { 'my-plugin': { a: '1', b: null } } },
    ]);
    expect(again.changes).toHaveLength(1);
    expect((roundTrip(post, again).data.pagesIndex[s.p] as any).pluginData).toEqual({
      'shared/my-plugin': { a: '1' },
    });
  });

  // Penpot's plugin API reads `:shared/<ns>` (getSharedPluginData) and
  // `:plugin/<plugin-id>` (getPluginData); nothing reads a bare `:<ns>`.
  it('stores namespaces where Penpot plugins read them', () => {
    const s = scene();
    const id = 'a1b2c3d4-0000-4000-8000-00000000abcd';
    const plan = planPages(s.f, [
      {
        op: 'set-plugin-data',
        pageId: s.p,
        pluginData: {
          'my-plugin': { k: 'shared' },
          [id]: { k: 'private' },
          'shared/explicit': { k: 'kept' },
          ':legacy': { k: 'raw' },
        },
      },
    ]);
    expect(plan.changes.map((c) => (c as any).namespace)).toEqual([
      'shared/my-plugin',
      `plugin/${id}`,
      'shared/explicit',
      'legacy',
    ]);
    // the plugin API takes any string namespace: so does this
    const spaced = planPages(s.f, [
      { op: 'set-plugin-data', pageId: s.p, pluginData: { 'my plugin': { a: 'x' } } },
    ]);
    expect((spaced.changes[0] as any).namespace).toBe('shared/my plugin');
  });

  it('library colour / typography / component plugin data (by id)', () => {
    const s = scene();
    const data = s.f.data as any;
    const c = '00000000-0000-4000-8000-0000000000c1';
    const t = '00000000-0000-4000-8000-0000000000c2';
    const k = '00000000-0000-4000-8000-0000000000c3';
    // undo leaves the namespace map (Penpot's `dissoc`): start with it so undo is exact
    const pd = () => ({ 'shared/p': {} });
    data.colors = { [c]: { id: c, name: 'Brand', color: '#ff0000', opacity: 1, pluginData: pd() } };
    data.typographies = {
      [t]: {
        id: t,
        name: 'Body',
        fontId: 'sourcesanspro',
        fontFamily: 'sourcesanspro',
        pluginData: pd(),
      },
    };
    data.components = {
      [k]: {
        id: k,
        name: 'Button',
        path: '',
        mainInstanceId: s.r.id,
        mainInstancePage: s.p,
        pluginData: pd(),
      },
    };
    const plan = planPages(s.f, [
      { op: 'set-plugin-data', scope: 'color', id: c as Uuid, pluginData: { p: { a: '1' } } },
      { op: 'set-plugin-data', scope: 'typography', id: t as Uuid, pluginData: { p: { a: '2' } } },
      { op: 'set-plugin-data', scope: 'component', id: k as Uuid, pluginData: { p: { a: '3' } } },
    ]);
    expect(plan.changes).toEqual([
      expect.objectContaining({
        objectType: 'color',
        objectId: c,
        namespace: 'shared/p',
        key: 'a',
        value: '1',
      }),
      expect.objectContaining({
        objectType: 'typography',
        objectId: t,
        namespace: 'shared/p',
        value: '2',
      }),
      expect.objectContaining({
        objectType: 'component',
        objectId: k,
        namespace: 'shared/p',
        value: '3',
      }),
    ]);
    expect(plan.summaries[0]).toMatch(/1 plugin data key\(s\) set on color "Brand"/);
    const post = roundTrip(s.f, plan);
    expect((post.data as any).colors[c].pluginData).toEqual({ 'shared/p': { a: '1' } });
    expect((post.data as any).typographies[t].pluginData).toEqual({ 'shared/p': { a: '2' } });
    expect((post.data as any).components[k].pluginData).toEqual({ 'shared/p': { a: '3' } });
    expect(() =>
      planPages(s.f, [{ op: 'set-plugin-data', scope: 'color', pluginData: { p: { a: '1' } } }]),
    ).toThrow(/id: required for scope color .*get_page_tokens/);
    expect(() =>
      planPages(s.f, [
        { op: 'set-plugin-data', scope: 'color', id: t as Uuid, pluginData: { p: { a: '1' } } },
      ]),
    ).toThrow(/no local color/);
    // by name too, as library ops take it
    const byName = planPages(s.f, [
      {
        op: 'set-plugin-data',
        scope: 'typography',
        id: 'Body' as Uuid,
        pluginData: { p: { a: 'n' } },
      },
    ]);
    expect(byName.changes[0]).toMatchObject({ objectType: 'typography', objectId: t });
  });

  it('refuses non-string values and empty namespaces', () => {
    const s = scene();
    expect(() =>
      planPages(s.f, [
        { op: 'set-plugin-data', pageId: s.p, pluginData: { p: { a: 1 as never } } },
      ]),
    ).toThrow(/expected a string \(plugin data stores strings/);
    expect(() =>
      planPages(s.f, [{ op: 'set-plugin-data', pageId: s.p, pluginData: { '': { a: 'x' } } }]),
    ).toThrow(/is empty/);
  });
});
