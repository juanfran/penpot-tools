import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { diffOf, foldSubtrees, otherDiffOf } from './diff.ts';
import { planEdit } from './ops/plan.ts';
import { frame, makeFile, rect, seed } from './testing/fixtures.ts';
import type { DiffEntry, Uuid } from './types.ts';

const ch = (c: unknown) => c as Change;

function scene() {
  const f = makeFile();
  const a = frame({ name: 'A' });
  const b = frame({ name: 'B', x: 500 });
  const r = rect({ name: 'R', parentId: a.id, frameId: a.id });
  seed(f, f.pageId, [a, b, r]);
  return { f, p: f.pageId, a, b, r };
}

function diff(f: ReturnType<typeof scene>['f'], changes: Change[]) {
  const post = structuredClone(f);
  applyChanges(post, changes);
  return diffOf(f, post, changes).map(({ kind, name, attrs, path }) => ({
    kind,
    name,
    path,
    ...(attrs ? { attrs } : {}),
  }));
}

describe('diffOf', () => {
  it('a shape modified then moved in the same plan reports both', () => {
    const s = scene();
    const set = ch({
      type: 'mod-obj',
      pageId: s.p,
      id: s.r.id,
      operations: [{ type: 'set', attr: 'name', val: 'R2' }],
    });
    const mov = ch({ type: 'mov-objects', pageId: s.p, parentId: s.b.id, shapes: [s.r.id] });
    const both = [
      { kind: 'modified', name: 'R2', path: 'B / R2', attrs: ['name'] },
      { kind: 'moved', name: 'R2', path: 'B / R2' },
    ];
    expect(diff(s.f, [set, mov])).toEqual(both);
    expect(diff(s.f, [mov, set])).toEqual([both[1], both[0]]);
  });

  it('assign keys count as modified attrs; created / deleted shapes report only that', () => {
    const s = scene();
    const n = rect({ name: 'N', parentId: s.a.id, frameId: s.a.id });
    expect(
      diff(s.f, [
        ch({
          type: 'mod-obj',
          pageId: s.p,
          id: s.a.id,
          operations: [{ type: 'assign', value: { opacity: 0.5, hidden: true } }],
        }),
        ch({ type: 'add-obj', pageId: s.p, id: n.id, obj: n, parentId: s.a.id, frameId: s.a.id }),
        ch({ type: 'mov-objects', pageId: s.p, parentId: s.b.id, shapes: [n.id] }),
        ch({
          type: 'mod-obj',
          pageId: s.p,
          id: s.r.id,
          operations: [{ type: 'set', attr: 'name', val: 'gone' }],
        }),
        ch({ type: 'mov-objects', pageId: s.p, parentId: s.b.id, shapes: [s.r.id] }),
        ch({ type: 'del-obj', pageId: s.p, id: s.r.id }),
      ]),
    ).toEqual([
      { kind: 'modified', name: 'A', path: 'A', attrs: ['opacity', 'hidden'] },
      { kind: 'created', name: 'N', path: 'B / N' },
      { kind: 'deleted', name: 'R', path: 'A / R' },
    ]);
  });
});

describe('diffOf: created and removed by the same plan', () => {
  it('a duplicate deleted again reports nothing; a layer deleted with its parent is counted', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'duplicate', ids: s.a.id },
        { op: 'delete', ids: '$0' },
      ],
    });
    expect(plan.diff.filter((d) => d.kind === 'created')).toEqual([]);
    expect(plan.diff.filter((d) => d.kind === 'deleted')).toEqual([]);
    const del = planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', ids: s.a.id }] });
    expect(del.diff.map((d) => `${d.kind} ${d.name}`).sort()).toEqual(['deleted A', 'deleted R']);
  });
});

describe('diffOf: path content', () => {
  it('the same path spelled otherwise is not a change; another path is', () => {
    const f = makeFile();
    const shape = {
      ...rect({ name: 'P' }),
      type: 'path',
      content: 'M640.0,136.5L642.0,141.5Z',
    } as unknown as ReturnType<typeof rect>;
    seed(f, f.pageId, [shape]);
    const set = (content: string) =>
      ch({
        type: 'mod-obj',
        pageId: f.pageId,
        id: shape.id,
        operations: [{ type: 'set', attr: 'content', val: content }],
      });
    expect(diff(f, [set('M640,136.5L642,141.5Z')])).toEqual([]);
    expect(diff(f, [set('M640,136.5L643,141.5Z')])).toEqual([
      { kind: 'modified', name: 'P', path: 'P', attrs: ['content'] },
    ]);
  });
});

describe('diffOf across pages (a duplicated page keeps the shape ids)', () => {
  it('a layer deleted on one page is "deleted", though its id lives on in another page', () => {
    const { f, p, a, r } = scene();
    const other = 'dup-page' as never;
    const pre = structuredClone(f);
    applyChanges(pre, [ch({ type: 'add-page', id: other, name: 'Copy' })]);
    const copy = structuredClone(f.data.pagesIndex[p]!.objects);
    (pre.data.pagesIndex[other] as { objects: unknown }).objects = copy;
    const changes = [ch({ type: 'del-obj', pageId: p, id: r.id })];
    const post = structuredClone(pre);
    applyChanges(post, changes);
    expect(diffOf(pre, post, changes)).toEqual([
      { kind: 'deleted', id: r.id, name: 'R', path: 'A / R', pageId: p, parentId: a.id },
    ]);
  });
});

const entry = (kind: DiffEntry['kind'], path: string): DiffEntry => ({
  kind,
  id: path as Uuid,
  name: path.split(' / ').at(-1)!,
  path,
});

describe('foldSubtrees', () => {
  it('two created layers of the same name each count their own children', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'duplicate', ids: s.a.id, dx: 0, dy: 300 },
        { op: 'duplicate', ids: s.a.id, dx: 0, dy: 600 },
      ],
    });
    const post = structuredClone(s.f);
    applyChanges(post, plan.changes);
    const out = foldSubtrees(diffOf(s.f, post, plan.changes));
    expect(out.map((x) => `${x.kind} ${x.path} +${x.inside ?? 0}`)).toEqual([
      'created A +1',
      'created A +1',
    ]);
  });

  it('folds created / deleted layers under a created / deleted parent, in order', () => {
    const out = foldSubtrees([
      entry('deleted', 'Board'),
      entry('deleted', 'Board / A'),
      entry('deleted', 'Board / A / B'),
      entry('modified', 'Other'),
      entry('modified', 'Board / Kept'),
      entry('created', 'New'),
      entry('created', 'New / Child'),
    ]);
    expect(out.map((x) => `${x.kind} ${x.path}${x.inside ? ` +${x.inside}` : ''}`)).toEqual([
      'deleted Board +2',
      'modified Other',
      'modified Board / Kept',
      'created New +1',
    ]);
  });
});

describe('plugin data and free guides in the diff', () => {
  it("a layer's plugin data is a modified attribute of it", () => {
    const s = scene();
    const c = ch({
      type: 'set-plugin-data',
      objectType: 'shape',
      objectId: s.a.id,
      pageId: s.p,
      namespace: 'shared/my-plugin',
      key: 'k',
      value: 'v',
    });
    expect(diff(s.f, [c])).toEqual([
      { kind: 'modified', name: 'A', path: 'A', attrs: ['pluginData'] },
    ]);
  });

  it('page / file / library plugin data and free guides are listed outside the layers', () => {
    const s = scene();
    const color = '00000000-0000-4000-8000-0000000000c1';
    (s.f.data as any).colors = { [color]: { id: color, name: 'Brand', color: '#f00', opacity: 1 } };
    const g = '00000000-0000-4000-8000-0000000000a1';
    const changes = [
      ch({ type: 'set-guide', pageId: s.p, id: g, params: { id: g, axis: 'x', position: 10 } }),
      // a board guide is on its board's layer entry, not here
      ch({
        type: 'set-guide',
        pageId: s.p,
        id: '00000000-0000-4000-8000-0000000000a2',
        params: {
          id: '00000000-0000-4000-8000-0000000000a2',
          axis: 'y',
          position: 1,
          frameId: s.a.id,
        },
      }),
      ch({
        type: 'set-plugin-data',
        objectType: 'page',
        objectId: s.p,
        namespace: 'shared/p',
        key: 'k',
        value: 'v',
      }),
      ch({
        type: 'set-plugin-data',
        objectType: 'file',
        namespace: 'legacy',
        key: 'k',
        value: 'v',
      }),
      ch({
        type: 'set-plugin-data',
        objectType: 'color',
        objectId: color,
        namespace: 'shared/p',
        key: 'k',
        value: null,
      }),
    ];
    const page = String((s.f.data.pagesIndex[s.p] as any).name);
    expect(otherDiffOf(s.f, changes)).toEqual([
      { what: `page ${JSON.stringify(page)}`, attrs: ['guide added', 'pluginData p'] },
      { what: 'file', attrs: ['pluginData :legacy'] },
      { what: 'color "Brand"', attrs: ['pluginData p'] },
    ]);
  });
});
