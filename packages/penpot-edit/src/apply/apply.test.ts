import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { parsePathContent } from '@penpot-tools/penpot-geom';
import {
  frame,
  group,
  makeFile,
  objectsOf,
  rect,
  ROOT_ID,
  seed,
  uuid,
} from '../testing/fixtures.ts';
import { applyChanges, UnsupportedChangeError } from './index.ts';
import { insertAtIndex } from './util.ts';
import { HIDDEN_THEME_ID } from './tokens.ts';
import type { Uuid } from '../types.ts';

const ch = (c: unknown) => c as Change;

describe('insertAtIndex (Penpot insert-at-index)', () => {
  it('counts the index on the list before removing the moved items', () => {
    expect(insertAtIndex(['a', 'b', 'c', 'd'], 2, ['a'])).toEqual(['b', 'a', 'c', 'd']);
    expect(insertAtIndex(['a', 'b', 'c', 'd'], 0, ['d'])).toEqual(['d', 'a', 'b', 'c']);
    expect(insertAtIndex(['a', 'b'], 99, ['x'])).toEqual(['a', 'b', 'x']);
    expect(insertAtIndex(['a', 'b'], -3, ['x'])).toEqual(['x', 'a', 'b']);
  });
});

describe('add-obj', () => {
  it('appends on top when index is absent and sets parent/frame ids', () => {
    const f = makeFile();
    const a = rect({ name: 'a' });
    const b = rect({ name: 'b' });
    applyChanges(f, [
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: a.id,
        obj: a,
        frameId: ROOT_ID,
        parentId: ROOT_ID,
      }),
      ch({ type: 'add-obj', pageId: f.pageId, id: b.id, obj: b, frameId: ROOT_ID }),
    ]);
    const o = objectsOf(f, f.pageId);
    expect(o[ROOT_ID]!['shapes']).toEqual([a.id, b.id]);
    expect(o[b.id]!['parentId']).toBe(ROOT_ID);
  });

  it('inserts at index and is idempotent for an id already listed', () => {
    const f = makeFile();
    const a = rect();
    const b = rect();
    const c = rect();
    seed(f, f.pageId, [a, b]);
    applyChanges(f, [
      ch({ type: 'add-obj', pageId: f.pageId, id: c.id, obj: c, frameId: ROOT_ID, index: 1 }),
    ]);
    applyChanges(f, [
      ch({ type: 'add-obj', pageId: f.pageId, id: c.id, obj: c, frameId: ROOT_ID, index: 0 }),
    ]);
    expect(objectsOf(f, f.pageId)[ROOT_ID]!['shapes']).toEqual([a.id, c.id, b.id]);
  });

  it('falls back to the root when parent or frame do not exist', () => {
    const f = makeFile();
    const a = rect();
    applyChanges(f, [
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: a.id,
        obj: a,
        frameId: uuid(),
        parentId: uuid(),
      }),
    ]);
    const o = objectsOf(f, f.pageId);
    expect(o[a.id]!['parentId']).toBe(ROOT_ID);
    expect(o[a.id]!['frameId']).toBe(ROOT_ID);
  });

  it('drops remoteSynced of a copy parent unless ignoreTouched', () => {
    const f = makeFile();
    const copy = frame({ shapeRef: uuid(), remoteSynced: true });
    seed(f, f.pageId, [copy]);
    const a = rect({ parentId: copy.id, frameId: copy.id });
    applyChanges(f, [
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: a.id,
        obj: a,
        frameId: copy.id,
        parentId: copy.id,
        ignoreTouched: true,
      }),
    ]);
    expect(objectsOf(f, f.pageId)[copy.id]!['remoteSynced']).toBe(true);
    const b = rect({ parentId: copy.id, frameId: copy.id });
    applyChanges(f, [
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: b.id,
        obj: b,
        frameId: copy.id,
        parentId: copy.id,
      }),
    ]);
    expect(objectsOf(f, f.pageId)[copy.id]!['remoteSynced']).toBeUndefined();
  });
});

describe('mod-obj', () => {
  it('sets attributes and removes them when set to null', () => {
    const f = makeFile();
    const a = rect({ blocked: true });
    seed(f, f.pageId, [a]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: a.id,
        operations: [
          { type: 'set', attr: 'name', val: 'renamed' },
          { type: 'set', attr: 'blocked', val: null },
        ],
      }),
    ]);
    const s = objectsOf(f, f.pageId)[a.id]!;
    expect(s['name']).toBe('renamed');
    expect('blocked' in s).toBe(false);
    expect(s['touched']).toBeUndefined();
  });

  it('marks the sync group touched on component copies', () => {
    const f = makeFile();
    const a = rect({ shapeRef: uuid(), remoteSynced: true });
    seed(f, f.pageId, [a]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: a.id,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
          { type: 'set', attr: 'r1', val: 4 },
        ],
      }),
    ]);
    const s = objectsOf(f, f.pageId)[a.id]!;
    expect(s['touched']).toEqual(['fill-group', 'radius-group']);
    expect(s['remoteSynced']).toBeUndefined();
  });

  it('assign = one set per key that differs, same flags (Penpot process-operation :assign)', () => {
    const f = makeFile();
    const fills = [{ fillColor: '#ff0000', fillOpacity: 1 }];
    const a = rect({ shapeRef: uuid(), fills, hidden: true, opacity: 1 });
    const b = rect({ shapeRef: uuid(), fills });
    seed(f, f.pageId, [a, b]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: a.id,
        operations: [
          // fills equal → no set, no touched; hidden null removes it; r1 differs
          { type: 'assign', value: { fills: structuredClone(fills), hidden: null, r1: 8 } },
        ],
      }),
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: b.id,
        operations: [{ type: 'assign', value: { r2: 3 }, ignoreTouched: true }],
      }),
    ]);
    const sa = objectsOf(f, f.pageId)[a.id]!;
    expect(sa['r1']).toBe(8);
    expect(sa['hidden']).toBeUndefined();
    expect(sa['touched']).toEqual(['visibility-group', 'radius-group']);
    const sb = objectsOf(f, f.pageId)[b.id]!;
    expect(sb['r2']).toBe(3);
    expect(sb['touched']).toBeUndefined();
  });

  it('stores path content sent as segments in the form a fresh get-file returns (string)', () => {
    const f = makeFile();
    const segs = [
      { command: 'move-to', params: { x: 0, y: 0 } },
      { command: 'line-to', params: { x: 10.1, y: 0 } },
      { command: 'close-path', params: {} },
    ];
    const p = { ...rect({}), type: 'path', content: segs };
    applyChanges(f, [
      ch({ type: 'add-obj', pageId: f.pageId, id: p.id, obj: p, frameId: ROOT_ID }),
    ]);
    const o = objectsOf(f, f.pageId);
    // float32, printed like Penpot's JSON (Java Double.toString)
    expect(o[p.id]!['content']).toBe('M0.0,0.0L10.100000381469727,0.0Z');
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: p.id,
        operations: [
          {
            type: 'assign',
            value: { content: [{ command: 'move-to', params: { x: 1, y: 2 } }] },
          },
        ],
      }),
    ]);
    expect(o[p.id]!['content']).toBe('M1.0,2.0');
    // a string is kept as sent
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: p.id,
        operations: [{ type: 'set', attr: 'content', val: 'M1 2 L3 4' }],
      }),
    ]);
    expect(o[p.id]!['content']).toBe('M1 2 L3 4');
  });

  it('sending the stored path again as segments is not a change (no touched on a copy)', () => {
    const f = makeFile();
    const p = { ...rect({ shapeRef: uuid() }), type: 'path', content: 'M0.0,0.0L10.0,0.0' };
    seed(f, f.pageId, [p as never]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: p.id,
        operations: [
          {
            type: 'set',
            attr: 'content',
            val: [
              { command: 'move-to', params: { x: 0, y: 0 } },
              { command: 'line-to', params: { x: 10, y: 0 } },
            ],
          },
        ],
      }),
    ]);
    const s = objectsOf(f, f.pageId)[p.id]!;
    expect(s['content']).toBe('M0.0,0.0L10.0,0.0');
    expect(s['touched']).toBeUndefined();
  });

  it('assign of an SVG path Penpot parses itself (arcs) flags the replica approximate', () => {
    const f = makeFile();
    const p = { ...rect({}), type: 'path', content: 'M0,0L10,0Z' };
    seed(f, f.pageId, [p as never]);
    const r = applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: p.id,
        operations: [{ type: 'assign', value: { content: 'M0,0 A5,5 0 0 1 10,0' } }],
      }),
    ]);
    expect(r.approximate).toHaveLength(1);
  });

  it('does not touch for equal values, sub-pixel geometry, ignoreTouched, ignoreGeometry or positionData', () => {
    const f = makeFile();
    const a = rect({ shapeRef: uuid(), x: 10 });
    seed(f, f.pageId, [a]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: a.id,
        operations: [
          { type: 'set', attr: 'x', val: 10.5 },
          { type: 'set', attr: 'fills', val: a.fills },
          { type: 'set', attr: 'opacity', val: 0.5, ignoreTouched: true },
          { type: 'set', attr: 'y', val: 50, ignoreGeometry: true },
          { type: 'set', attr: 'positionData', val: [] },
        ],
      }),
    ]);
    const s = objectsOf(f, f.pageId)[a.id]!;
    expect(s['touched']).toBeUndefined();
    expect(s['x']).toBe(10.5);
    expect(s['y']).toBe(50);
    // width is geometry but uses the normal precision and ignores ignoreGeometry
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: a.id,
        operations: [{ type: 'set', attr: 'width', val: 100.5, ignoreGeometry: true }],
      }),
    ]);
    expect(objectsOf(f, f.pageId)[a.id]!['touched']).toEqual(['geometry-group']);
  });

  it('adds text diff groups for text content and token groups for appliedTokens', () => {
    const f = makeFile();
    const content = (text: string, fontSize = '14') => ({
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [{ type: 'paragraph', children: [{ text, fontSize }] }],
        },
      ],
    });
    const t = { ...rect({ shapeRef: uuid() }), type: 'text', content: content('hi') } as never;
    seed(f, f.pageId, [t]);
    const id = (t as { id: Uuid }).id;
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id,
        operations: [{ type: 'set', attr: 'content', val: content('ho') }],
      }),
    ]);
    expect(objectsOf(f, f.pageId)[id]!['touched']).toEqual(['content-group', 'text-content-text']);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id,
        operations: [{ type: 'set', attr: 'content', val: content('ho', '20') }],
      }),
    ]);
    expect(objectsOf(f, f.pageId)[id]!['touched']).toContain('text-content-attribute');

    const r = rect({ shapeRef: uuid() });
    seed(f, f.pageId, [r]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: r.id,
        operations: [{ type: 'set', attr: 'appliedTokens', val: { r1: 'radius.m', p1: 'x' } }],
      }),
    ]);
    expect(objectsOf(f, f.pageId)[r.id]!['touched']).toEqual(['radius-group']);
  });

  it('set-touched and set-remote-synced only stick on copies', () => {
    const f = makeFile();
    const copy = rect({ shapeRef: uuid() });
    const plain = rect({ touched: ['fill-group'] });
    seed(f, f.pageId, [copy, plain]);
    const ops = [
      { type: 'set-touched', touched: ['name-group'] },
      { type: 'set-remote-synced', remoteSynced: true },
    ];
    applyChanges(f, [
      ch({ type: 'mod-obj', pageId: f.pageId, id: copy.id, operations: ops }),
      ch({ type: 'mod-obj', pageId: f.pageId, id: plain.id, operations: ops }),
    ]);
    const o = objectsOf(f, f.pageId);
    expect(o[copy.id]!['touched']).toEqual(['name-group']);
    expect(o[copy.id]!['remoteSynced']).toBe(true);
    expect(o[plain.id]!['touched']).toBeUndefined();
    expect(o[plain.id]!['remoteSynced']).toBeUndefined();
  });

  it('reports a missing shape as skipped', () => {
    const f = makeFile();
    const r = applyChanges(f, [
      ch({ type: 'mod-obj', pageId: f.pageId, id: uuid(), operations: [] }),
    ]);
    expect(r.skipped).toHaveLength(1);
  });
});

describe('del-obj', () => {
  it('removes the whole subtree and the id from the parent', () => {
    const f = makeFile();
    const b = frame();
    const g = group({ parentId: b.id, frameId: b.id });
    const r = rect({ parentId: g.id, frameId: b.id });
    const keep = rect();
    seed(f, f.pageId, [b, g, r, keep]);
    applyChanges(f, [ch({ type: 'del-obj', pageId: f.pageId, id: b.id })]);
    const o = objectsOf(f, f.pageId);
    expect(Object.keys(o).sort()).toEqual([ROOT_ID, keep.id].sort());
    expect(o[ROOT_ID]!['shapes']).toEqual([keep.id]);
  });
});

describe('mov-objects', () => {
  function setup() {
    const f = makeFile();
    const [a, b, c, d] = [
      rect({ name: 'a' }),
      rect({ name: 'b' }),
      rect({ name: 'c' }),
      rect({ name: 'd' }),
    ];
    const board = frame({ name: 'board' });
    const g = group({ name: 'g', parentId: board.id, frameId: board.id });
    seed(f, f.pageId, [a!, b!, c!, d!, board, g]);
    return { f, a: a!, b: b!, c: c!, d: d!, board, g };
  }

  it('uses insert-at-index semantics inside the same parent', () => {
    const { f, a, b, c, d, board } = setup();
    applyChanges(f, [
      ch({ type: 'mov-objects', pageId: f.pageId, parentId: ROOT_ID, shapes: [a.id], index: 2 }),
    ]);
    expect(objectsOf(f, f.pageId)[ROOT_ID]!['shapes']).toEqual([b.id, a.id, c.id, d.id, board.id]);
  });

  it('without index, a shape already in the target parent keeps its place', () => {
    const { f, a, b, c, d, board } = setup();
    applyChanges(f, [
      ch({ type: 'mov-objects', pageId: f.pageId, parentId: ROOT_ID, shapes: [a.id] }),
    ]);
    expect(objectsOf(f, f.pageId)[ROOT_ID]!['shapes']).toEqual([a.id, b.id, c.id, d.id, board.id]);
  });

  it('moves between parents, honours afterShape, and recomputes frameId down to frames', () => {
    const { f, a, b, board, g } = setup();
    const inner = frame({ parentId: ROOT_ID });
    const deep = rect({ parentId: inner.id, frameId: inner.id });
    seed(f, f.pageId, [inner, deep]);
    applyChanges(f, [
      ch({ type: 'mov-objects', pageId: f.pageId, parentId: g.id, shapes: [a.id, inner.id] }),
      ch({
        type: 'mov-objects',
        pageId: f.pageId,
        parentId: g.id,
        shapes: [b.id],
        afterShape: a.id,
      }),
    ]);
    const o = objectsOf(f, f.pageId);
    expect(o[g.id]!['shapes']).toEqual([a.id, b.id, inner.id]);
    expect(o[a.id]!['parentId']).toBe(g.id);
    expect(o[a.id]!['frameId']).toBe(board.id);
    expect(o[inner.id]!['frameId']).toBe(board.id);
    expect(o[deep.id]!['frameId']).toBe(inner.id);
    expect(o[ROOT_ID]!['shapes']).not.toContain(a.id);
  });

  it('is a no-op (whole change) when any shape would move into itself or a copy', () => {
    const { f, a, board, g } = setup();
    const before = structuredClone(f);
    const r1 = applyChanges(f, [
      ch({ type: 'mov-objects', pageId: f.pageId, parentId: g.id, shapes: [a.id, board.id] }),
    ]);
    expect(r1.skipped[0]!.reason).toMatch(/inside itself/);
    const copy = frame({ shapeRef: uuid() });
    seed(before, before.pageId, [copy]);
    const f2 = structuredClone(before);
    const r2 = applyChanges(f2, [
      ch({ type: 'mov-objects', pageId: f2.pageId, parentId: copy.id, shapes: [a.id] }),
    ]);
    expect(r2.skipped[0]!.reason).toMatch(/copy/);
    expect(f2).toEqual(before);
    applyChanges(f2, [
      ch({
        type: 'mov-objects',
        pageId: f2.pageId,
        parentId: copy.id,
        shapes: [a.id],
        allowAlteringCopies: true,
      }),
    ]);
    expect(objectsOf(f2, f2.pageId)[copy.id]!['shapes']).toEqual([a.id]);
  });
});

describe('reorder-children', () => {
  it('sorts by the given list, unknown ids first', () => {
    const f = makeFile();
    const [a, b, c] = [rect(), rect(), rect()];
    seed(f, f.pageId, [a!, b!, c!]);
    applyChanges(f, [
      ch({ type: 'reorder-children', pageId: f.pageId, parentId: ROOT_ID, shapes: [c!.id, a!.id] }),
    ]);
    expect(objectsOf(f, f.pageId)[ROOT_ID]!['shapes']).toEqual([b!.id, c!.id, a!.id]);
  });

  it('refuses copies unless allowAlteringCopies', () => {
    const f = makeFile();
    const copy = frame({ shapeRef: uuid() });
    const [a, b] = [rect({ parentId: copy.id }), rect({ parentId: copy.id })];
    seed(f, f.pageId, [copy, a!, b!]);
    applyChanges(f, [
      ch({ type: 'reorder-children', pageId: f.pageId, parentId: copy.id, shapes: [b!.id, a!.id] }),
    ]);
    expect(objectsOf(f, f.pageId)[copy.id]!['shapes']).toEqual([a!.id, b!.id]);
  });
});

describe('reg-objects', () => {
  it('recomputes group bounds from children (nested first) and leaves frames alone', () => {
    const f = makeFile();
    const board = frame({ x: 0, y: 0, width: 500, height: 500 });
    const outer = group({ parentId: board.id, frameId: board.id, x: 0, y: 0, width: 1, height: 1 });
    const inner = group({ parentId: outer.id, frameId: board.id, x: 0, y: 0, width: 1, height: 1 });
    const r1 = rect({ parentId: inner.id, frameId: board.id, x: 10, y: 20, width: 30, height: 40 });
    const r2 = rect({ parentId: outer.id, frameId: board.id, x: 100, y: 5, width: 10, height: 10 });
    seed(f, f.pageId, [board, outer, inner, r1, r2]);
    applyChanges(f, [ch({ type: 'reg-objects', pageId: f.pageId, shapes: [r1.id] })]);
    const o = objectsOf(f, f.pageId);
    expect(o[inner.id]!['selrect']).toEqual({
      x: 10,
      y: 20,
      width: 30,
      height: 40,
      x1: 10,
      y1: 20,
      x2: 40,
      y2: 60,
    });
    expect(o[outer.id]!['selrect']).toMatchObject({ x: 10, y: 5, width: 100, height: 55 });
    expect(o[outer.id]!['x']).toBe(10);
    expect(o[outer.id]!['flipX']).toBe(false);
    expect(o[board.id]!['width']).toBe(500);
  });

  it('masked groups take the first child geometry', () => {
    const f = makeFile();
    const g = group({ maskedGroup: true });
    const mask = rect({ parentId: g.id, x: 5, y: 5, width: 10, height: 10 });
    const other = rect({ parentId: g.id, x: 0, y: 0, width: 100, height: 100 });
    seed(f, f.pageId, [g, mask, other]);
    applyChanges(f, [ch({ type: 'reg-objects', pageId: f.pageId, shapes: [g.id] })]);
    expect(objectsOf(f, f.pageId)[g.id]!['width']).toBe(10);
  });
});

describe('pages', () => {
  it('add / mod / mov / del', () => {
    const f = makeFile();
    const p2 = uuid();
    const p3 = uuid();
    applyChanges(f, [
      ch({ type: 'add-page', id: p2, name: 'Two' }),
      ch({ type: 'add-page', page: { id: p3, name: 'Three', objects: {}, index: 0 } }),
      ch({ type: 'mod-page', id: p2, name: 'Deux', background: '#112233' }),
    ]);
    expect(f.data.pages).toEqual([p3, f.pageId, p2]);
    expect(f.data.pagesIndex[p2]!.name).toBe('Deux');
    expect((f.data.pagesIndex[p2] as never as Record<string, unknown>)['background']).toBe(
      '#112233',
    );
    expect('index' in (f.data.pagesIndex[p3] as object)).toBe(false);
    expect(Object.keys(f.data.pagesIndex[p2]!.objects)).toEqual([ROOT_ID]);
    applyChanges(f, [
      ch({ type: 'mod-page', id: p2, background: null }),
      ch({ type: 'mov-page', id: p3, index: 2 }),
    ]);
    expect('background' in (f.data.pagesIndex[p2] as object)).toBe(false);
    expect(f.data.pages).toEqual([f.pageId, p3, p2]);
    applyChanges(f, [ch({ type: 'del-page', id: p3 })]);
    expect(f.data.pages).toEqual([f.pageId, p2]);
    expect(f.data.pagesIndex[p3]).toBeUndefined();
  });
});

describe('colors and typographies', () => {
  it('mod-color replaces, mod-typography merges, mod of a missing entry is a no-op', () => {
    const f = makeFile();
    const id = uuid();
    const tid = uuid();
    applyChanges(f, [
      ch({
        type: 'add-color',
        color: { id, name: 'red', color: '#ff0000', opacity: 1, path: 'brand' },
      }),
      ch({ type: 'mod-color', color: { id, name: 'Red', color: '#ee0000', opacity: 1 } }),
      ch({ type: 'mod-color', color: { id: uuid(), name: 'ghost', color: '#000000' } }),
      ch({
        type: 'add-typography',
        typography: { id: tid, name: 'H1', fontSize: '24', fontId: 'x' },
      }),
      ch({ type: 'mod-typography', typography: { id: tid, name: 'H1', fontSize: '32' } }),
    ]);
    expect(f.data.colors).toEqual({ [id]: { id, name: 'Red', color: '#ee0000', opacity: 1 } });
    expect(f.data.typographies![tid]).toEqual({ id: tid, name: 'H1', fontSize: '32', fontId: 'x' });
    applyChanges(f, [ch({ type: 'del-color', id }), ch({ type: 'del-typography', id: tid })]);
    expect(f.data.colors).toEqual({});
  });
});

describe('components', () => {
  it('add, mod (drops absent variant fields), del (keeps objects), restore', () => {
    const f = makeFile();
    const main = frame({ componentRoot: true, mainInstance: true });
    const child = rect({ parentId: main.id, frameId: main.id });
    seed(f, f.pageId, [main, child]);
    const id = uuid();
    const vid = uuid();
    applyChanges(f, [
      ch({
        type: 'add-component',
        id,
        name: 'Btn',
        path: 'ui',
        mainInstanceId: main.id,
        mainInstancePage: f.pageId,
        variantId: vid,
      }),
    ]);
    expect(f.data.components![id]).toMatchObject({ name: 'Btn', variantId: vid });
    applyChanges(f, [ch({ type: 'mod-component', id, name: 'Button' })]);
    const comp = f.data.components![id] as unknown as Record<string, unknown>;
    expect(comp['name']).toBe('Button');
    expect(comp['path']).toBe('ui');
    expect(comp['variantId']).toBeUndefined();
    applyChanges(f, [ch({ type: 'del-component', id })]);
    const del = f.data.components![id] as unknown as Record<string, unknown>;
    expect(del['deleted']).toBe(true);
    expect(Object.keys(del['objects'] as object).sort()).toEqual([main.id, child.id].sort());
    applyChanges(f, [ch({ type: 'restore-component', id, pageId: f.pageId })]);
    expect(f.data.components![id]).toEqual({
      id,
      name: 'Button',
      path: 'ui',
      mainInstanceId: main.id,
      mainInstancePage: f.pageId,
    });
    applyChanges(f, [ch({ type: 'del-component', id, skipUndelete: true })]);
    expect(f.data.components![id]).toBeUndefined();
  });

  it('del with a delta moves path and boolean content and text position data too', () => {
    const f = makeFile();
    const main = frame({ componentRoot: true, mainInstance: true });
    const own = { parentId: main.id, frameId: main.id };
    const path = rect({ ...own, type: 'path', content: 'M10,20L30,20L30,40Z' });
    const bool = rect({ ...own, type: 'bool', content: 'M10,20L30,20L30,40Z' });
    const text = rect({
      ...own,
      type: 'text',
      content: { type: 'root' },
      positionData: [{ x: 10, y: 20, width: 5, height: 5, text: 'a' }],
    });
    seed(f, f.pageId, [main, path, bool, text]);
    const id = uuid();
    applyChanges(f, [
      ch({
        type: 'add-component',
        id,
        name: 'Icon',
        path: '',
        mainInstanceId: main.id,
        mainInstancePage: f.pageId,
      }),
      ch({ type: 'del-component', id, delta: { x: 5, y: 7 } }),
    ]);
    const kept = (f.data.components![id] as unknown as Record<string, unknown>)[
      'objects'
    ] as Record<string, Record<string, unknown>>;
    const moved = parsePathContent('M15,27L35,27L35,47Z');
    expect(parsePathContent(kept[path.id]!['content'] as string)).toEqual(moved);
    expect(parsePathContent(kept[bool.id]!['content'] as string)).toEqual(moved);
    expect(kept[text.id]).toMatchObject({
      content: { type: 'root' },
      positionData: [{ x: 15, y: 27, width: 5, height: 5, text: 'a' }],
      selrect: { x: 5, y: 7 },
    });
    // the page's own layers stay
    expect(objectsOf(f, f.pageId)[path.id]!['content']).toBe('M10,20L30,20L30,40Z');
  });
});

describe('tokens', () => {
  const setA = uuid();
  const setB = uuid();
  const tok = uuid();
  const theme = uuid();

  it('creates the library (with Penpot hidden theme) and status on first change', () => {
    const f = makeFile();
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: ' Brand / Light ' } }),
    ]);
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['Brand/Light']);
    expect(f.tokens!.themes[0]!.id).toBe(HIDDEN_THEME_ID);
    expect((f.data as never as Record<string, unknown>)['tokensStatus']).toEqual({
      activeThemeIds: [],
      activeSetIds: [],
    });
  });

  it('token add / update / rename keeps position / delete', () => {
    const f = makeFile();
    const t2 = uuid();
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: 'A' } }),
      ch({
        type: 'set-token',
        setId: setA,
        tokenId: tok,
        attrs: { id: tok, name: 'c.primary', type: 'color', value: '#f00' },
      }),
      ch({
        type: 'set-token',
        setId: setA,
        tokenId: t2,
        attrs: { id: t2, name: 'c.secondary', type: 'color', value: '#0f0' },
      }),
      ch({
        type: 'set-token',
        setId: setA,
        tokenId: tok,
        attrs: { name: 'c.main', value: '#e00' },
      }),
    ]);
    expect(f.tokens!.sets[0]!.tokens).toEqual([
      { id: tok, name: 'c.main', type: 'color', value: '#e00', description: '' },
      { id: t2, name: 'c.secondary', type: 'color', value: '#0f0', description: '' },
    ]);
    applyChanges(f, [ch({ type: 'set-token', setId: setA, tokenId: tok, attrs: null })]);
    expect(f.tokens!.sets[0]!.tokens.map((t) => t.id)).toEqual([t2]);
    const r = applyChanges(f, [
      ch({ type: 'set-token', setId: uuid(), tokenId: tok, attrs: null }),
    ]);
    expect(r.skipped).toHaveLength(1);
  });

  it('sets keep tree order; rename renames theme references; delete disables them', () => {
    const f = makeFile();
    const setC = uuid();
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: 'Brand/Light' } }),
      ch({ type: 'set-token-set', id: setB, attrs: { id: setB, name: 'Core' } }),
      ch({ type: 'set-token-set', id: setC, attrs: { id: setC, name: 'Brand/Dark' } }),
      ch({
        type: 'set-token-theme',
        id: theme,
        attrs: { id: theme, name: 'Light', group: 'Mode', sets: ['Brand/Light', 'Core'] },
      }),
    ]);
    // Brand/Dark groups with Brand/Light, before Core
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['Brand/Light', 'Brand/Dark', 'Core']);
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: 'Brand/Day' } }),
    ]);
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['Brand/Day', 'Brand/Dark', 'Core']);
    const th = f.tokens!.themes.find((t) => t.id === theme)!;
    expect([...th.sets].sort()).toEqual(['Brand/Day', 'Core']);
    applyChanges(f, [ch({ type: 'set-token-set', id: setB, attrs: null })]);
    expect(f.tokens!.themes.find((t) => t.id === theme)!.sets).toEqual(['Brand/Day']);
  });

  it('set-token-set on an existing set REPLACES it: missing tokens means empty (Penpot quirk)', () => {
    const f = makeFile();
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: 'A' } }),
      ch({
        type: 'set-token',
        setId: setA,
        tokenId: tok,
        attrs: { id: tok, name: 'x', type: 'number', value: '1' },
      }),
      ch({ type: 'set-token-set', id: setA, attrs: { id: setA, name: 'A', description: 'd' } }),
    ]);
    expect(f.tokens!.sets[0]!.tokens).toEqual([]);
  });

  it('themes: add, merge update, rename drops active path, delete, status', () => {
    const f = makeFile();
    const t2 = uuid();
    applyChanges(f, [
      ch({
        type: 'set-token-theme',
        id: theme,
        attrs: { id: theme, name: 'Light', group: 'Mode', sets: [] },
      }),
      ch({
        type: 'set-token-theme',
        id: t2,
        attrs: { id: t2, name: 'Dark', group: 'Mode', sets: [] },
      }),
      ch({ type: 'set-token-theme', id: theme, attrs: { id: theme, name: 'Day', group: 'Mode' } }),
      ch({ type: 'set-tokens-status', themeIds: [theme], setIds: [] }),
    ]);
    const names = f.tokens!.themes.map((t) => `${t.group}/${t.name}`);
    expect(names).toEqual(['/__PENPOT__HIDDEN__TOKEN__THEME__', 'Mode/Day', 'Mode/Dark']);
    expect((f.data as never as Record<string, unknown>)['tokensStatus']).toEqual({
      activeThemeIds: [theme],
      activeSetIds: [],
    });
    applyChanges(f, [ch({ type: 'set-token-theme', id: theme, attrs: null })]);
    expect(f.tokens!.themes.map((t) => t.name)).toEqual([
      '__PENPOT__HIDDEN__TOKEN__THEME__',
      'Dark',
    ]);
  });
});

it('throws UnsupportedChangeError for unknown change types', () => {
  const f = makeFile();
  expect(() => applyChanges(f, [ch({ type: 'set-tokens-lib', tokensLib: null })])).toThrow(
    UnsupportedChangeError,
  );
});

describe('wire forms', () => {
  it('accepts the kebab-case attr names lagged changes come back with', () => {
    const f = makeFile();
    const r = rect({ shapeRef: uuid() });
    seed(f, f.pageId, [r]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: r.id,
        operations: [{ type: 'set', attr: 'applied-tokens', val: { r1: 'radius.s' } }],
      }),
    ]);
    const s = objectsOf(f, f.pageId)[r.id]!;
    expect(s['appliedTokens']).toEqual({ r1: 'radius.s' });
    expect('applied-tokens' in s).toBe(false);
    expect(s['touched']).toEqual(['radius-group']);
  });

  it('move-token-set renames keeping tokens, and reorders with beforePath', () => {
    const f = makeFile();
    const [a, b, t] = [uuid(), uuid(), uuid()];
    applyChanges(f, [
      ch({ type: 'set-token-set', id: a, attrs: { id: a, name: 'G/a' } }),
      ch({ type: 'set-token-set', id: b, attrs: { id: b, name: 'G/b' } }),
      ch({
        type: 'set-token',
        setId: b,
        tokenId: t,
        attrs: { id: t, name: 'x', type: 'number', value: '1' },
      }),
      ch({ type: 'set-token-theme', id: uuid(), attrs: { name: 'T', group: '', sets: ['G/b'] } }),
      ch({
        type: 'move-token-set',
        fromPath: ['G', 'b'],
        toPath: ['G', 'c'],
        beforePath: null,
        beforeGroup: null,
      }),
    ]);
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['G/a', 'G/c']);
    expect(f.tokens!.sets[1]!.tokens).toHaveLength(1);
    expect(f.tokens!.themes.find((x) => x.name === 'T')!.sets).toEqual(['G/c']);
    applyChanges(f, [
      ch({
        type: 'move-token-set',
        fromPath: ['G', 'c'],
        toPath: ['G', 'c'],
        beforePath: ['G', 'a'],
        beforeGroup: false,
      }),
    ]);
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['G/c', 'G/a']);
  });
});
