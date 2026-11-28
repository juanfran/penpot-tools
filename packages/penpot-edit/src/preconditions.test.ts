import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { partitionChanges, entityKey } from './partition.ts';
import {
  captureEntityPrecondition,
  capturePreconditions,
  checkPreconditions,
  hashShape,
} from './preconditions.ts';
import { frame, makeFile, objectsOf, rect, ROOT_ID, seed, uuid } from './testing/fixtures.ts';

const ch = (c: unknown) => c as Change;

describe('hashShape', () => {
  it('is stable across key order, null vs absent and float noise', () => {
    const a = {
      name: 'x',
      x: 0.1 + 0.2,
      fills: [{ fillColor: '#fff', fillOpacity: 1 }],
      blocked: null,
    };
    const b = { fills: [{ fillOpacity: 1, fillColor: '#fff' }], x: 0.3, name: 'x' };
    expect(hashShape(a)).toBe(hashShape(b));
    expect(hashShape({ x: -0 })).toBe(hashShape({ x: 0 }));
    expect(hashShape(a, ['name'])).toBe(hashShape({ name: 'x', other: 1 }, ['name']));
    expect(hashShape(a, ['name'])).not.toBe(hashShape({ name: 'y' }, ['name']));
  });
});

describe('capture / check', () => {
  it('reports which attrs changed, old vs new', () => {
    const f = makeFile();
    const r = rect({ name: 'Card' });
    seed(f, f.pageId, [r]);
    const pre = capturePreconditions(f, f.pageId, [r.id], ['fills', 'name']);
    expect(checkPreconditions(f, pre)).toEqual([]);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: r.id,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
        ],
      }),
    ]);
    const [fail] = checkPreconditions(f, pre);
    expect(fail!.changedAttrs).toEqual(['fills']);
    expect(fail!.reason).toContain('Card');
    expect(fail!.reason).toContain('#B1B2B5');
    expect(fail!.reason).toContain('#000000');
  });

  it('existence and non-existence', () => {
    const f = makeFile();
    const r = rect();
    const ghost = uuid();
    seed(f, f.pageId, [r]);
    const pre = [
      ...capturePreconditions(f, f.pageId, [r.id], []),
      ...capturePreconditions(f, f.pageId, [ghost], ['name']),
    ];
    expect(pre[1]!.hash).toBeNull();
    applyChanges(f, [ch({ type: 'del-obj', pageId: f.pageId, id: r.id })]);
    seed(f, f.pageId, [rect({ id: ghost })]);
    const fails = checkPreconditions(f, pre);
    expect(fails.map((x) => x.reason)).toEqual([
      expect.stringContaining('was deleted'),
      expect.stringContaining('exists now'),
    ]);
  });

  it('works for library entities and tokens', () => {
    const f = makeFile();
    const setId = uuid();
    const tok = uuid();
    applyChanges(f, [
      ch({ type: 'set-token-set', id: setId, attrs: { id: setId, name: 'S' } }),
      ch({
        type: 'set-token',
        setId,
        tokenId: tok,
        attrs: { id: tok, name: 'a', type: 'color', value: '#fff' },
      }),
    ]);
    const p = captureEntityPrecondition(f, 'token', setId, tok);
    expect(checkPreconditions(f, [p])).toEqual([]);
    applyChanges(f, [ch({ type: 'set-token', setId, tokenId: tok, attrs: { value: '#000' } })]);
    expect(checkPreconditions(f, [p])[0]!.reason).toMatch(/token .* changed/);
  });
});

describe('partitionChanges', () => {
  it('drops the failing shape and everything built on it, keeps the rest', () => {
    const f = makeFile();
    const board = frame();
    const other = rect();
    seed(f, f.pageId, [board, other]);
    const newBox = frame({ parentId: board.id, frameId: board.id });
    const newKid = rect({ parentId: newBox.id, frameId: newBox.id });
    const changes = [
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: newBox.id,
        obj: newBox,
        parentId: board.id,
        frameId: board.id,
      }),
      ch({
        type: 'add-obj',
        pageId: f.pageId,
        id: newKid.id,
        obj: newKid,
        parentId: newBox.id,
        frameId: newBox.id,
      }),
      ch({ type: 'mod-obj', pageId: f.pageId, id: newKid.id, operations: [] }),
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: other.id,
        operations: [{ type: 'set', attr: 'name', val: 'ok' }],
      }),
      ch({ type: 'reg-objects', pageId: f.pageId, shapes: [newKid.id, other.id] }),
    ];
    const failed = new Set([entityKey({ pageId: f.pageId, shapeId: board.id })]);
    const { kept, dropped } = partitionChanges(f, changes, failed);
    expect(dropped.map((d) => d.index)).toEqual([0, 1, 2]);
    expect(kept.map((c) => c.type)).toEqual(['mod-obj', 'reg-objects']);
    expect((kept[1] as { shapes: string[] }).shapes).toEqual([other.id]);
  });

  it('refuses to delete a subtree when a descendant changed', () => {
    const f = makeFile();
    const board = frame();
    const kid = rect({ parentId: board.id, frameId: board.id });
    seed(f, f.pageId, [board, kid]);
    const { kept } = partitionChanges(
      f,
      [ch({ type: 'del-obj', pageId: f.pageId, id: board.id })],
      new Set([entityKey({ pageId: f.pageId, shapeId: kid.id })]),
    );
    expect(kept).toEqual([]);
    expect(objectsOf(f, f.pageId)[ROOT_ID]).toBeDefined();
  });
});

describe('hashShape: wire-normalised values hash equal', () => {
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    expect(hashShape(a)).toBe(hashShape(b));
  it('path content: our string, the server string (float32, Java doubles) and segments', () => {
    const ours = { type: 'path', content: 'M20,200 L80,200 L50.1,250 Z' };
    const server = { type: 'path', content: 'M20.0,200.0L80.0,200.0L50.099998474121094,250.0Z' };
    const segs = {
      type: 'path',
      content: [
        { command: 'move-to', params: { x: 20, y: 200 } },
        { command: 'line-to', params: { x: 80, y: 200 } },
        { command: 'line-to', params: { x: 50.1, y: 250 } },
        { command: 'close-path', params: {} },
      ],
    };
    same(ours, server);
    same(ours, segs);
    expect(hashShape(ours)).not.toBe(hashShape({ type: 'path', content: 'M20,200L80,201Z' }));
  });
  it('colour case, empty lists ≡ absent, touched order, false flags ≡ absent', () => {
    same(
      {
        fills: [{ fillColor: '#AABBCC', fillOpacity: 1 }],
        strokes: [],
        flipX: false,
        hidden: false,
      },
      { fills: [{ fillColor: '#aabbcc', fillOpacity: 1 }] },
    );
    same({ touched: ['fill-group', 'name-group'] }, { touched: ['name-group', 'fill-group'] });
    same({ touched: [] }, { touched: null });
    same({ appliedTokens: {} }, {});
    expect(hashShape({ hidden: true })).not.toBe(hashShape({}));
    expect(hashShape({ name: '#ABC' })).not.toBe(hashShape({ name: '#abc' }));
  });
});

describe('conflict messages', () => {
  it('name the semantic change once: text old → new, size once (not width + selrect + points)', () => {
    const f = makeFile();
    const t = rect({ name: 'Title', width: 207, height: 36 }) as unknown as Record<string, unknown>;
    t['type'] = 'text';
    const content = (words: string) => ({
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [{ type: 'paragraph', children: [{ text: words, fontSize: '30' }] }],
        },
      ],
    });
    t['content'] = content('Saturday walk');
    seed(f, f.pageId, [t as never]);
    const attrs = ['width', 'selrect', 'points', 'content', 'positionData'];
    const pre = capturePreconditions(f, f.pageId, [t['id'] as never], attrs);
    const sr = t['selrect'] as Record<string, number>;
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: t['id'] as never,
        operations: [
          { type: 'set', attr: 'content', val: content('Saturday mushroom walk') },
          { type: 'set', attr: 'width', val: 185 },
          { type: 'set', attr: 'selrect', val: { ...sr, width: 185, x2: sr['x1']! + 185 } },
          {
            type: 'set',
            attr: 'points',
            val: [
              { x: 0, y: 0 },
              { x: 185, y: 0 },
              { x: 185, y: 36 },
              { x: 0, y: 36 },
            ],
          },
        ],
      }),
    ]);
    const [fail] = checkPreconditions(f, pre);
    expect(fail!.changedAttrs).toEqual(['width', 'selrect', 'points', 'content']);
    expect(fail!.reason).toMatch(
      /changed since it was read: text: "Saturday walk" → "Saturday mushroom walk"; width: 207 → 185$/,
    );
  });

  it('a style-only text change and fills read as such', () => {
    const f = makeFile();
    const r = rect({ name: 'Card' });
    seed(f, f.pageId, [r]);
    const pre = capturePreconditions(f, f.pageId, [r.id], ['fills']);
    applyChanges(f, [
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: r.id,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 0.5 }] },
        ],
      }),
    ]);
    expect(checkPreconditions(f, pre)[0]!.reason).toMatch(/fills: #B1B2B5 → #000000 50%$/);
  });
});
