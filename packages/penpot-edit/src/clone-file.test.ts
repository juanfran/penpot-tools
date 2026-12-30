import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { cloneFile, liveObjects, shareFile } from './clone-file.ts';
import { frame, group, makeFile, rect, seed } from './testing/fixtures.ts';
import type { Uuid } from './types.ts';

describe('cloneFile', () => {
  it('copies as structuredClone does, sharing nothing', () => {
    const src = {
      id: 'a',
      none: undefined,
      nil: null,
      n: Number.NaN,
      list: [1, { deep: [true, 'x'] }, undefined],
      bare: Object.assign(Object.create(null) as object, { k: { v: 1 } }),
      at: new Date(5),
      map: new Map([['k', { v: 1 }]]),
    };
    const out = cloneFile(src);
    expect(out).toStrictEqual(structuredClone(src));
    expect('none' in out).toBe(true);
    expect(out.list[1]).not.toBe(src.list[1]);
    expect(out.map.get('k')).not.toBe(src.map.get('k'));
    (out.list[1] as { deep: unknown[] }).deep.push('new');
    expect((src.list[1] as { deep: unknown[] }).deep).toHaveLength(2);
  });

  it('keeps a key named __proto__ as data', () => {
    const src = JSON.parse('{"__proto__":{"x":1},"y":2}') as Record<string, unknown>;
    const out = cloneFile(src);
    expect(Object.keys(out)).toEqual(['__proto__', 'y']);
    expect((out as { x?: number }).x).toBeUndefined();
  });
});

describe('shareFile', () => {
  const ch = (c: unknown) => c as Change;

  function setup() {
    const f = makeFile();
    const p = f.pageId;
    const a = frame({ name: 'A', width: 200, height: 200 });
    const b = frame({ name: 'B', x: 300, width: 200, height: 200 });
    const inA = (name: string) => rect({ name, parentId: a.id, frameId: a.id });
    const [one, two] = [inA('One'), inA('Two')];
    const g = group({ name: 'G', parentId: b.id, frameId: b.id });
    const inG = rect({ name: 'In G', x: 310, y: 10, parentId: g.id, frameId: b.id });
    const copy = rect({
      name: 'Copy',
      shapeRef: one.id,
      remoteSynced: true,
      pluginData: { ns: { k: 'v' } },
    });
    seed(f, p, [a, b, one, two, g, inG, copy]);
    const fresh = rect({ name: 'New' });
    const mod = (id: Uuid, ...operations: unknown[]) =>
      ch({ type: 'mod-obj', pageId: p, id, operations });
    const plugin = (value: string | null) =>
      ch({
        type: 'set-plugin-data',
        objectType: 'shape',
        objectId: copy.id,
        pageId: p,
        namespace: 'ns',
        key: 'k',
        value,
      });
    const steps: Record<string, Change[]> = {
      add: [
        ch({ type: 'add-obj', pageId: p, id: fresh.id, obj: fresh, parentId: a.id, frameId: a.id }),
      ],
      set: [
        mod(
          copy.id,
          { type: 'set', attr: 'width', val: 77 },
          { type: 'set', attr: 'opacity', val: 0.5 },
        ),
      ],
      assign: [mod(one.id, { type: 'assign', value: { name: 'Renamed' } })],
      touched: [
        mod(
          copy.id,
          { type: 'set-touched', touched: ['name-group'] },
          { type: 'set-remote-synced', remoteSynced: false },
        ),
      ],
      delete: [ch({ type: 'del-obj', pageId: p, id: one.id })],
      reorder: [
        ch({ type: 'reorder-children', pageId: p, parentId: a.id, shapes: [two.id, one.id] }),
      ],
      move: [ch({ type: 'mov-objects', pageId: p, parentId: b.id, shapes: [one.id, two.id] })],
      'move a group': [ch({ type: 'mov-objects', pageId: p, parentId: a.id, shapes: [g.id] })],
      reg: [
        mod(inG.id, {
          type: 'set',
          attr: 'selrect',
          val: { x: 310, y: 10, width: 90, height: 90, x1: 310, y1: 10, x2: 400, y2: 100 },
        }),
        ch({ type: 'reg-objects', pageId: p, shapes: [inG.id] }),
      ],
      plugin: [plugin('new')],
      'plugin removed': [plugin(null)],
      page: [
        ch({ type: 'mod-page', id: p, name: 'Other' }),
        ch({ type: 'set-guide', pageId: p, id: a.id, params: { axis: 'x', position: 1 } }),
      ],
    };
    return { f, steps };
  }

  it.each(Object.keys(setup().steps))(
    '%s: as on a full copy, and the source stays as it was',
    (name) => {
      const { f, steps } = setup();
      const before = structuredClone(f);
      const full = cloneFile(f);
      const shared = shareFile(f);
      applyChanges(full, steps[name]!);
      expect(applyChanges(shared, steps[name]!).skipped).toEqual([]);
      expect(shared).toStrictEqual(full);
      expect(shared).not.toStrictEqual(before);
      expect(f).toStrictEqual(before);
    },
  );

  it('the source can change without the copy noticing, copy after copy', () => {
    const { f, steps } = setup();
    const first = shareFile(f);
    const at0 = structuredClone(first);
    applyChanges(f, steps['set']!);
    const second = shareFile(f);
    const at1 = structuredClone(second);
    applyChanges(f, steps['move']!);
    applyChanges(second, steps['plugin']!);
    expect(first).toStrictEqual(at0);
    expect(second).not.toStrictEqual(at1);
    expect(f.data).not.toStrictEqual(at1.data);
  });

  it('a layer read through liveObjects shows the changes made after', () => {
    const { f, steps } = setup();
    const before = structuredClone(f);
    const shared = shareFile(f);
    const plain = shared.data.pagesIndex[f.pageId]!.objects;
    const live = liveObjects(plain);
    const held = Object.fromEntries(Object.keys(live).map((id) => [id, live[id as Uuid]!]));
    applyChanges(shared, steps['set']!);
    applyChanges(shared, steps['move']!);
    expect(held).toStrictEqual({ ...plain });
    expect(Object.keys(live)).toEqual(Object.keys(plain));
    expect(live['nope' as Uuid]).toBeUndefined();
    expect(f).toStrictEqual(before);
  });

  it('copies no layer, and one written in place throws', () => {
    const { f } = setup();
    const shared = shareFile(f);
    const [mine, theirs] = [f, shared].map((x) => x.data.pagesIndex[f.pageId]!.objects);
    for (const [id, o] of Object.entries(mine!)) expect(theirs![id as Uuid]).toBe(o);
    const some = Object.values(theirs!)[1] as unknown as { name: string };
    expect(() => (some.name = 'x')).toThrow(TypeError);
  });
});
