import { describe, expect, it } from 'vitest';
import { planPages, uniqueName, createFileInProject } from './pages.ts';
import { frame, makeFile, obj, rect, roundTrip, ROOT_ID, seed, uuid } from '../ops/test-helpers.ts';
import type { Uuid } from '../types.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 100, height: 100 });
  const r = rect({
    name: 'r',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 10,
    width: 10,
    height: 10,
  });
  const main = frame({ name: 'Button', x: 200, y: 0, width: 80, height: 30 });
  const label = rect({
    name: 'label',
    parentId: main.id,
    frameId: main.id,
    x: 210,
    y: 5,
    width: 20,
    height: 20,
  });
  const comp = uuid();
  Object.assign(main, {
    componentId: comp,
    componentFile: f.id,
    componentRoot: true,
    mainInstance: true,
  });
  seed(f, p, [board, r, main, label]);
  (f.data as any).components = {
    [comp]: { id: comp, name: 'Button', path: '', mainInstanceId: main.id, mainInstancePage: p },
  };
  (f.data.pagesIndex[p] as any).background = '#EEEEEE';
  return { f, p, board, r, main, label, comp };
}

describe('planPages', () => {
  it('create with a unique default name and an index; rename; background; move', () => {
    const s = scene();
    const plan = planPages(s.f, [
      { op: 'create' },
      { op: 'create', name: 'Mobile', index: 0 },
      { op: 'rename', pageId: s.p, name: 'Desktop' },
      { op: 'set-background', pageId: s.p, color: '#101010' },
    ]);
    const post = roundTrip(s.f, plan);
    const [p2, p3] = plan.pages;
    expect(post.data.pages).toEqual([p3, s.p, p2]);
    expect(post.data.pagesIndex[p2!]!.name).toBe('Page 2');
    expect(post.data.pagesIndex[s.p]).toMatchObject({ name: 'Desktop', background: '#101010' });
    const moved = planPages(post, [{ op: 'move', pageId: p3!, index: -1 }]);
    expect(roundTrip(post, moved).data.pages).toEqual([s.p, p2, p3]);
    expect(plan.atomic).toBe(true);
  });

  it('duplicate: same shape ids, main components become copies, placed after the source', () => {
    const s = scene();
    const plan = planPages(s.f, [{ op: 'duplicate', pageId: s.p }]);
    const post = roundTrip(s.f, plan);
    const np = plan.pages[0]!;
    expect(post.data.pages).toEqual([s.p, np]);
    expect(post.data.pagesIndex[np]).toMatchObject({
      name: 'Page 1 (copy)',
      background: '#EEEEEE',
    });
    expect(obj(post, np, ROOT_ID).shapes).toEqual(obj(post, s.p, ROOT_ID).shapes);
    expect(obj(post, np, s.r.id)).toMatchObject({ parentId: s.board.id, x: 10 });
    const copy = obj(post, np, s.main.id);
    expect(copy).toMatchObject({ componentId: s.comp, componentRoot: true, shapeRef: s.main.id });
    expect(copy.mainInstance).toBeUndefined();
    expect(obj(post, np, s.label.id).shapeRef).toBe(s.label.id);
    // the original main is untouched
    expect(obj(post, s.p, s.main.id).mainInstance).toBe(true);
    expect(plan.warnings.join('\n')).toMatch(/became copies/);
    const again = planPages(post, [{ op: 'duplicate', pageId: s.p }]);
    expect(roundTrip(post, again).data.pagesIndex[again.pages[0]!]!.name).toBe('Page 1 (copy) 2');
  });

  it('duplicate: flows, guides and default grids come along (Penpot adds the whole page)', () => {
    const s = scene();
    const fl = uuid();
    const g = uuid();
    Object.assign(s.f.data.pagesIndex[s.p] as any, {
      flows: { [fl]: { id: fl, name: 'Main', startingFrame: s.board.id } },
      guides: { [g]: { id: g, axis: 'y', position: 40, frameId: s.board.id } },
      defaultGrids: { square: { size: 8, color: { color: '#000000', opacity: 0.1 } } },
    });
    const plan = planPages(s.f, [{ op: 'duplicate', pageId: s.p }]);
    const post = roundTrip(s.f, plan);
    const np = post.data.pagesIndex[plan.pages[0]!] as any;
    expect(np.flows).toEqual({ [fl]: { id: fl, name: 'Main', startingFrame: s.board.id } });
    expect(np.guides[g]).toMatchObject({ axis: 'y', position: 40, frameId: s.board.id });
    expect(np.defaultGrids.square.size).toBe(8);
    expect(plan.warnings.join('\n')).not.toMatch(/not duplicated/);
  });

  it('duplicate: variant mains get new ids and new components', () => {
    const s = scene();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    // valid as Penpot checks it: the set, its main and its component share one name
    const set = frame({
      name: 'Btn / Primary',
      x: 500,
      y: 0,
      width: 200,
      height: 100,
      isVariantContainer: true,
    });
    const v = frame({
      name: 'Btn / Primary',
      parentId: set.id,
      frameId: set.id,
      x: 510,
      y: 10,
      width: 50,
      height: 20,
    });
    const vc = uuid();
    Object.assign(v, {
      componentId: vc,
      componentFile: s.f.id,
      componentRoot: true,
      mainInstance: true,
      variantId: set.id,
      variantName: 'Primary',
    });
    seed(s.f, s.p, [set, v]);
    (s.f.data as any).components[vc] = {
      id: vc,
      name: 'Primary',
      path: 'Btn',
      mainInstanceId: v.id,
      mainInstancePage: s.p,
      variantId: set.id,
      variantProperties: [{ name: 'Type', value: 'Primary' }],
    };
    void objs;
    const plan = planPages(s.f, [{ op: 'duplicate', pageId: s.p, name: 'Copy' }]);
    const post = roundTrip(s.f, plan);
    const np = plan.pages[0]!;
    const newObjs = post.data.pagesIndex[np]!.objects as Record<string, any>;
    expect(newObjs[v.id]).toBeUndefined();
    const nv = Object.values(newObjs).find((o) => o.mainInstance && o.variantId)!;
    expect(nv.mainInstance).toBe(true);
    expect(nv.componentId).not.toBe(vc);
    expect(newObjs[nv.variantId].isVariantContainer).toBe(true);
    expect((post.data as any).components[nv.componentId]).toMatchObject({
      mainInstanceId: nv.id,
      mainInstancePage: np,
      variantId: nv.variantId,
    });
  });

  it('delete: refuses the last page and pages with mains (unless force)', () => {
    const s = scene();
    expect(() => planPages(s.f, [{ op: 'delete', pageId: s.p }])).toThrow(/only page/);
    const two = roundTrip(s.f, planPages(s.f, [{ op: 'create', name: 'Other' }]));
    expect(() => planPages(two, [{ op: 'delete', pageId: s.p }])).toThrow(/main component.*force/);
    const plan = planPages(two, [{ op: 'delete', pageId: s.p, force: true }]);
    expect(plan.changes.map((c) => c.type)).toEqual(['del-component', 'del-page']);
    // same engine inverse bug as for shapes: soft del-component is undone with add-component
    const post = roundTrip(two, plan, { inverseHazards: true });
    expect(post.data.pages).toHaveLength(1);
  });

  it('$N names the page an earlier op made; summaries say what each op did, new names included', () => {
    const s = scene();
    const plan = planPages(s.f, [
      { op: 'create', name: 'Repro' },
      { op: 'duplicate', pageId: s.p, name: 'Home copy' },
      { op: 'rename', pageId: '$0' as Uuid, name: 'Scratch' },
      { op: 'move', pageId: '$1' as Uuid, index: 0 },
      { op: 'rename', pageId: s.p, name: 'Home' },
    ]);
    const [created, dup] = plan.pages;
    expect(plan.pages[2]).toBe(created);
    expect(plan.pages[3]).toBe(dup);
    expect(plan.summaries).toEqual([
      `op #0 created page "Repro" ${created}`,
      `op #1 duplicated page "Page 1" as "Home copy" ${dup} (4 layer(s); layer ids are kept, as in Penpot: pass pageId with them)`,
      `op #2 renamed page "Repro" to "Scratch" ${created}`,
      'op #3 moved page "Home copy" to position 0 (0 = first)',
      `op #4 renamed page "Page 1" to "Home" ${s.p}`,
    ]);
    // the duplicate's layers are created on the new page, not "replaced"
    expect(plan.diff.every((d) => d.kind === 'created' && d.pageId === dup)).toBe(true);
    expect(() => planPages(s.f, [{ op: 'rename', pageId: '$0' as Uuid, name: 'x' }])).toThrow(
      /op #0 \(rename\): pageId \$0: \$N refers to the page of an earlier op/,
    );
  });

  it('input errors', () => {
    const s = scene();
    expect(() => planPages(s.f, [{ op: 'rename', pageId: uuid() as Uuid, name: 'x' }])).toThrow(
      /not found/,
    );
    expect(() => planPages(s.f, [{ op: 'set-background', pageId: s.p, color: 'blue' }])).toThrow(
      /hex color/,
    );
    expect(() => planPages(s.f, [{ op: 'nuke' } as never])).toThrow(/unknown page op/);
  });

  it('uniqueName and createFileInProject', async () => {
    expect(uniqueName('Page', new Set(['Page 1', 'Page 2']), (n) => ` ${n}`, true)).toBe('Page 3');
    expect(uniqueName('A', new Set(['B']), (n) => ` ${n}`)).toBe('A');
    const calls: unknown[] = [];
    const client = {
      createFile: async (p: Uuid, n: string) => (calls.push([p, n]), { id: 'x' }),
    } as never;
    await createFileInProject(client, 'proj' as Uuid, '  My file ');
    expect(calls).toEqual([['proj', 'My file']]);
    await expect(createFileInProject(client, 'proj' as Uuid, ' ')).rejects.toThrow(/file name/);
  });
});
