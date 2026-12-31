import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { simulate } from '../simulate.ts';
import { PlanError } from './context.ts';
import {
  frame,
  groupOf,
  makeFile,
  obj,
  rect,
  roundTrip,
  ROOT_ID,
  seed,
  text,
  uuid,
} from './test-helpers.ts';
import type { Uuid } from '../types.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const a = frame({ name: 'A', x: 0, y: 0, width: 200, height: 200 });
  const b = frame({ name: 'B', x: 300, y: 0, width: 200, height: 200 });
  const r1 = rect({
    name: 'r1',
    parentId: a.id,
    frameId: a.id,
    x: 10,
    y: 10,
    width: 20,
    height: 20,
  });
  const r2 = rect({
    name: 'r2',
    parentId: a.id,
    frameId: a.id,
    x: 40,
    y: 10,
    width: 20,
    height: 20,
  });
  const r3 = rect({
    name: 'r3',
    parentId: a.id,
    frameId: a.id,
    x: 70,
    y: 10,
    width: 20,
    height: 20,
  });
  const gx = rect({
    name: 'gx',
    parentId: a.id,
    frameId: a.id,
    x: 10,
    y: 100,
    width: 20,
    height: 20,
  });
  const g = groupOf([gx], { name: 'G', parentId: a.id, frameId: a.id });
  gx.parentId = g.id;
  const inner = frame({
    name: 'Inner',
    parentId: b.id,
    frameId: b.id,
    x: 310,
    y: 10,
    width: 50,
    height: 50,
  });
  const deep = rect({
    name: 'deep',
    parentId: inner.id,
    frameId: inner.id,
    x: 320,
    y: 20,
    width: 10,
    height: 10,
  });
  seed(f, p, [a, b, r1, r2, r3, g, gx, inner, deep]);
  return { f, p, a, b, r1, r2, r3, g, gx, inner, deep };
}

const kids = (file: any, p: Uuid, id: Uuid) => obj(file, p, id).shapes as Uuid[];

describe('reparent', () => {
  it('keeps the page position, recomputes frameId of the subtree, resets constraints', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: s.inner.id, parent: s.a.id }],
    });
    const post = roundTrip(s.f, plan);
    expect(kids(post, s.p, s.a.id).at(-1)).toBe(s.inner.id);
    expect(obj(post, s.p, s.inner.id)).toMatchObject({
      parentId: s.a.id,
      frameId: s.a.id,
      x: 310,
      constraintsH: 'left',
      hideInViewer: true,
    });
    expect(obj(post, s.p, s.deep.id).frameId).toBe(s.inner.id);
    expect(plan.atomic).toBe(true);
    expect(plan.diff.find((d) => d.id === s.inner.id)).toMatchObject({
      name: 'Inner',
      path: 'A / Inner',
    });
  });

  it('index / above / below and x/y relative to the new parent', () => {
    const s = scene();
    const at0 = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'reparent', ids: s.deep.id, parent: s.a.id, index: 0 }],
      }),
    );
    expect(kids(at0, s.p, s.a.id)[0]).toBe(s.deep.id);
    const above = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'reparent', ids: s.deep.id, parent: s.a.id, above: s.r1.id }],
      }),
    );
    expect(kids(above, s.p, s.a.id).slice(0, 2)).toEqual([s.r1.id, s.deep.id]);
    const placed = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'reparent', ids: s.deep.id, parent: s.a.id, x: 5, y: 6 }],
      }),
    );
    expect(obj(placed, s.p, s.deep.id).selrect).toMatchObject({ x: 5, y: 6 });
  });

  it('deletes a group left empty and to the root clears constraints', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: s.gx.id, parent: 'root' }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.g.id)).toBeUndefined();
    expect(obj(post, s.p, s.gx.id)).toMatchObject({ parentId: ROOT_ID, frameId: ROOT_ID });
    expect(obj(post, s.p, s.gx.id).constraintsH).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/left empty and was deleted/);
  });

  it('into a flex board: becomes a flex item (the layout pass places it); out of it: layout item data removed', () => {
    const s = scene();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    objs[s.b.id]!['layout'] = 'flex';
    objs[s.inner.id]!['layoutItemHSizing'] = 'fill';
    objs[s.inner.id]!['layoutItemMargin'] = { m1: 4, m2: 4, m3: 4, m4: 4 };
    objs[s.inner.id]!['appliedTokens'] = { m1: 'space.s', fill: 'color.bg' };
    const into = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: s.r1.id, parent: s.b.id }],
    });
    roundTrip(s.f, into);
    expect(into.warnings.join('\n')).not.toMatch(/re-lays/);
    const out = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.inner.id, parent: s.a.id }] }),
    );
    expect(obj(out, s.p, s.inner.id).layoutItemHSizing).toBeUndefined();
    expect(obj(out, s.p, s.inner.id).layoutItemMargin).toBeUndefined();
    expect(obj(out, s.p, s.inner.id).appliedTokens).toEqual({ fill: 'color.bg' });
  });

  it('refuses cycles and non-container parents', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.b.id, parent: s.deep.id }] }),
    ).toThrow(/cannot move "B" into itself/);
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.b.id, parent: s.inner.id }] }),
    ).toThrow(/into itself/);
  });
});

describe('reorder', () => {
  it('front / back / forward / backward / index', () => {
    const s = scene();
    const run = (op: any) =>
      kids(
        roundTrip(
          s.f,
          planEdit(s.f, { pageId: s.p, ops: [{ op: 'reorder', ids: s.r1.id, ...op }] }),
        ),
        s.p,
        s.a.id,
      );
    const [r1, r2, r3, g] = [s.r1.id, s.r2.id, s.r3.id, s.g.id];
    expect(run({ to: 'front' })).toEqual([r2, r3, g, r1]);
    expect(run({ to: 'forward' })).toEqual([r2, r1, r3, g]);
    expect(run({ index: 2 })).toEqual([r2, r3, r1, g]);
    expect(run({ index: -1 })).toEqual([r2, r3, g, r1]);
    expect(run({ above: g })).toEqual([r2, r3, g, r1]);
    const back = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reorder', ids: [s.r3.id, s.g.id], to: 'back' }],
    });
    expect(kids(roundTrip(s.f, back), s.p, s.a.id)).toEqual([r3, g, r1, r2]);
    const fwd = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reorder', ids: [s.r1.id, s.r2.id], to: 'front' }],
    });
    expect(kids(roundTrip(s.f, fwd), s.p, s.a.id)).toEqual([r3, g, r1, r2]);
    const noop = planEdit(s.f, { pageId: s.p, ops: [{ op: 'reorder', ids: s.r1.id, to: 'back' }] });
    expect(noop.changes).toEqual([]);
  });
});

describe('delete', () => {
  it('deletes the whole subtree and empty parent groups; undo re-creates everything', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'delete', ids: [s.gx.id, s.inner.id] }],
    });
    const post = roundTrip(s.f, plan);
    for (const id of [s.gx.id, s.g.id, s.inner.id, s.deep.id])
      expect(obj(post, s.p, id)).toBeUndefined();
    expect(
      plan.diff
        .filter((d) => d.kind === 'deleted')
        .map((d) => d.name)
        .sort(),
      // the content of a deleted layer counts too (folded under it in the MCP's diff)
    ).toEqual(['G', 'Inner', 'deep', 'gx']);
    expect(plan.preconditions.find((c) => c.shapeId === s.inner.id)?.attrs).toEqual(['*']);
  });

  it('refuses main component instances unless force (then soft-deletes the component)', () => {
    const s = scene();
    const comp = uuid();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    Object.assign(objs[s.inner.id]!, {
      componentId: comp,
      componentFile: s.f.id,
      componentRoot: true,
      mainInstance: true,
    });
    (s.f.data as any).components = {
      [comp]: {
        id: comp,
        name: 'Inner',
        path: '',
        mainInstanceId: s.inner.id,
        mainInstancePage: s.p,
      },
    };
    expect(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', ids: s.b.id }] })).toThrow(
      /main component instance.*force: true/,
    );
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', ids: s.b.id, force: true }] });
    expect(plan.changes[0]).toMatchObject({ type: 'del-component', id: comp });
    // The inverse of the soft del-component is Penpot's own undo: restore-component.
    expect(plan.inverse).toContainEqual({ type: 'restore-component', id: comp, pageId: s.p });
    const post = roundTrip(s.f, plan);
    expect((post.data as any).components[comp].deleted).toBe(true);
    expect(simulate(post, plan.inverse).hazards).toEqual([]);
  });

  it('inside a copy: hides instead of deleting; interactions to deleted boards are dropped', () => {
    const s = scene();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    Object.assign(objs[s.inner.id]!, {
      componentId: uuid(),
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: uuid(),
    });
    Object.assign(objs[s.deep.id]!, { shapeRef: uuid() });
    objs[s.r1.id]!['interactions'] = [
      {
        eventType: 'click',
        actionType: 'navigate',
        destination: s.b.id,
        preserveScrollPosition: false,
      },
      { eventType: 'click', actionType: 'open-url', url: 'https://example.com' },
    ];
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'delete', ids: s.deep.id },
        { op: 'delete', ids: s.b.id },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.b.id)).toBeUndefined();
    expect(obj(post, s.p, s.r1.id).interactions).toHaveLength(1);
    expect(plan.warnings.join('\n')).toMatch(/hidden instead of deleted/);
  });
});

describe('duplicate', () => {
  it('deep clone with new ids, remapped parents/frames, right above the original', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.b.id }] });
    const post = roundTrip(s.f, plan);
    const [copy] = plan.results[0]!.created;
    const c = obj(post, s.p, copy!);
    expect(c).toMatchObject({ name: 'B', x: 550, parentId: ROOT_ID }); // root boards go width + 50 to the right
    const [innerCopy] = c.shapes;
    expect(innerCopy).not.toBe(s.inner.id);
    const ic = obj(post, s.p, innerCopy);
    expect(ic).toMatchObject({ parentId: copy, frameId: copy, x: 560 });
    expect(obj(post, s.p, ic.shapes[0]).frameId).toBe(innerCopy);
    const root = obj(post, s.p, ROOT_ID).shapes;
    expect(root.indexOf(copy)).toBe(root.indexOf(s.b.id) + 1);
  });

  it('a top-level board duplicated over other boards says where it landed and a free spot', () => {
    const s = scene();
    const first = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.b.id }] });
    expect(first.warnings.join('\n')).not.toMatch(/landed/);
    const once = roundTrip(s.f, first);
    // the same duplicate again lands on the first copy (Penpot's place: width + 50)
    const again = planEdit(once, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.b.id }] });
    const [dup] = again.results[0]!.created;
    const b = obj(once, s.p, s.b.id);
    const right = Math.max(
      ...(obj(once, s.p, ROOT_ID).shapes as string[]).map((id) => {
        const o = obj(once, s.p, id as Uuid);
        return o.selrect.x + o.selrect.width;
      }),
    );
    const w = again.warnings.find((x) => x.includes('landed'));
    expect(w).toContain(
      `duplicate "B" ${dup} landed at ${b.x + b.width + 50},${b.y} ${b.width}×${b.height}, over top-level board "B" ${first.results[0]!.created[0]}`,
    );
    expect(w).toContain(`ids:"${dup}", x:${Math.ceil(right + 50)}`);
    // in place is meant to overlap
    const inPlace = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.b.id, inPlace: true } as never],
    });
    expect(inPlace.warnings.join('\n')).not.toMatch(/landed/);
  });

  it('count + offset for variations, name template; shapes stay in place by default', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.r1.id, count: 3, dy: 30, name: '{name} v{index}' }],
    });
    const post = roundTrip(s.f, plan);
    const made = plan.results[0]!.created.map((id) => obj(post, s.p, id));
    expect(made.map((m) => [m.name, m.y])).toEqual([
      ['r1 v1', 40],
      ['r1 v2', 70],
      ['r1 v3', 100],
    ]);
    expect(kids(post, s.p, s.a.id).slice(0, 4)).toEqual([s.r1.id, ...plan.results[0]!.created]);
    const inPlace = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.gx.id }] });
    expect(obj(roundTrip(s.f, inPlace), s.p, inPlace.results[0]!.created[0]!).x).toBe(10);
  });

  it('a main instance duplicates as a copy of it; a copy keeps its shapeRef', () => {
    const s = scene();
    const comp = uuid();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    Object.assign(objs[s.inner.id]!, {
      componentId: comp,
      componentFile: s.f.id,
      componentRoot: true,
      mainInstance: true,
    });
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.inner.id }] });
    const post = roundTrip(s.f, plan);
    const c = obj(post, s.p, plan.results[0]!.created[0]!);
    expect(c).toMatchObject({ componentId: comp, componentRoot: true, shapeRef: s.inner.id });
    expect(c.mainInstance).toBeUndefined();
    expect(obj(post, s.p, c.shapes[0]).shapeRef).toBe(s.deep.id);
    expect(plan.warnings.join('\n')).toMatch(/the duplicate is a copy/);
    // duplicating that copy keeps the links to the main
    const again = planEdit(post, { pageId: s.p, ops: [{ op: 'duplicate', ids: c.id }] });
    const c2 = obj(roundTrip(post, again), s.p, again.results[0]!.created[0]!);
    expect(c2).toMatchObject({ shapeRef: s.inner.id, componentRoot: true });
  });

  it('results feed later ops through $N', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'duplicate', ids: s.r1.id, count: 2, dx: 0, dy: 40 },
        { op: 'set', ids: '$0.1', props: { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] } },
        { op: 'rename', ids: '$0', name: 'Variant {index}' },
      ],
    });
    const post = roundTrip(s.f, plan);
    const [v1, v2] = plan.results[0]!.created;
    expect(obj(post, s.p, v2!).fills[0].fillColor).toBe('#00FF00');
    expect(obj(post, s.p, v1!).name).toBe('Variant 1');
    expect(obj(post, s.p, v2!).name).toBe('Variant 2');
  });
});

describe('group / ungroup / wrap-in-board', () => {
  it('group: selrect from the children, where the topmost child was; ungroup is its inverse in layer terms', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'group', ids: [s.r3.id, s.r1.id], name: 'Pair' }],
    });
    const post = roundTrip(s.f, plan);
    const gid = plan.results[0]!.created[0]!;
    expect(kids(post, s.p, s.a.id)).toEqual([s.r2.id, gid, s.g.id]);
    const g = obj(post, s.p, gid);
    expect(g).toMatchObject({
      name: 'Pair',
      type: 'group',
      frameId: s.a.id,
      shapes: [s.r1.id, s.r3.id],
    });
    expect(g.selrect).toMatchObject({ x: 10, y: 10, width: 80, height: 20 });
    expect(obj(post, s.p, s.r1.id).constraintsH).toBe('scale');

    const un = planEdit(post, { pageId: s.p, ops: [{ op: 'ungroup', ids: gid }] });
    const back = roundTrip(post, un);
    expect(kids(back, s.p, s.a.id)).toEqual([s.r2.id, s.r1.id, s.r3.id, s.g.id]);
    expect(obj(back, s.p, gid)).toBeUndefined();
  });

  it('group refuses shapes of different parents', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'group', ids: [s.r1.id, s.deep.id] }] }),
    ).toThrow(PlanError);
  });

  it('ungroup a board with flex layout drops the children layout data', () => {
    const s = scene();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    objs[s.inner.id]!['layout'] = 'flex';
    objs[s.deep.id]!['layoutItemHSizing'] = 'fill';
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'ungroup', ids: s.inner.id }] }),
    );
    expect(obj(post, s.p, s.deep.id)).toMatchObject({ parentId: s.b.id, frameId: s.b.id });
    expect(obj(post, s.p, s.deep.id).layoutItemHSizing).toBeUndefined();
    expect(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'ungroup', ids: s.r1.id }] })).toThrow(
      /only groups/,
    );
  });

  it('wrap-in-board: new board around the shapes, optional flex layout', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'wrap-in-board',
          ids: [s.r1.id, s.r2.id],
          name: 'Row',
          layout: 'flex',
          props: { layoutGap: { rowGap: 0, columnGap: 8 } },
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    const bid = plan.results[0]!.created[0]!;
    const b = obj(post, s.p, bid);
    expect(b).toMatchObject({
      type: 'frame',
      name: 'Row',
      layout: 'flex',
      // Penpot derives the direction from the arrangement (checked with the
      // editor): back shape on the left → row-reverse keeps the visual order
      layoutFlexDir: 'row-reverse',
      layoutGap: { rowGap: 0, columnGap: 8 },
      // and the new board hugs its content
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
      fills: [],
      hideInViewer: true,
    });
    expect(b.selrect).toMatchObject({ x: 10, y: 10, width: 50, height: 20 });
    expect(b.shapes).toEqual([s.r1.id, s.r2.id]);
    expect(obj(post, s.p, s.r1.id).frameId).toBe(bid);
    expect(kids(post, s.p, s.a.id)).toEqual([bid, s.r3.id, s.g.id]);
  });
});

describe('rename and flags', () => {
  it('rename templates: {text} of the shape or its first text, {index}', () => {
    const f = makeFile();
    const p = f.pageId;
    const list = frame({ name: 'List', x: 0, y: 0, width: 100, height: 100 });
    const items = [0, 1].map((i) =>
      frame({
        name: 'Board',
        parentId: list.id,
        frameId: list.id,
        x: 0,
        y: i * 40,
        width: 100,
        height: 30,
      }),
    );
    const labels = items.map((it, i) =>
      text({
        text: i ? 'Second item' : '  First\nitem ',
        parentId: it.id,
        frameId: it.id,
        x: 0,
        y: i * 40,
        width: 50,
        height: 20,
      }),
    );
    seed(f, p, [list, ...items, ...labels]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [
        { op: 'rename', selector: { type: 'board', childOf: list.id }, name: '{index}. {text}' },
      ],
    });
    const post = roundTrip(f, plan);
    // reading order (top to bottom), not the layer panel's
    expect(obj(post, p, items[0]!.id).name).toBe('1. First item');
    expect(obj(post, p, items[1]!.id).name).toBe('2. Second item');
  });

  it('hide only the shape, lock the subtree', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          { op: 'hide', ids: s.b.id },
          { op: 'lock', ids: s.b.id },
        ],
      }),
    );
    expect(obj(post, s.p, s.b.id)).toMatchObject({ hidden: true, blocked: true });
    expect(obj(post, s.p, s.deep.id).hidden).toBeUndefined();
    expect(obj(post, s.p, s.deep.id).blocked).toBe(true);
  });
});

describe('targets', () => {
  it('errors: unknown op, missing id, empty selector, both ids and selector', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'explode', ids: s.r1.id } as never] }),
    ).toThrow(/unknown op/);
    expect(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', ids: uuid() }] })).toThrow(
      /not found/,
    );
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', selector: { name: 'nope' } }] }),
    ).toThrow(/matched no shape/);
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', selector: { path: 'B / R1' } }] }),
    ).toThrow(`did you mean: ${s.r1.id} "A / r1"`);
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', ids: s.r1.id, selector: { name: 'r1' } }] }),
    ).toThrow(/exactly one of ids or selector/);
    expect(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', ids: '$3' }] })).toThrow(
      /has not run yet/,
    );
  });
});

describe('emptied hug board', () => {
  it('moving every child out of a hugging row fixes its height and says why', () => {
    const f = makeFile();
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 150,
      height: 60,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
    const a = rect({
      name: 'a',
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      parentId: row.id,
      frameId: row.id,
    });
    seed(f, f.pageId, [row, a]);
    const plan = planEdit(f, {
      pageId: f.pageId,
      ops: [{ op: 'reparent', ids: [a.id], parent: 'root' }],
    });
    const post = simulate(f, plan.changes).post;
    expect(obj(post, f.pageId, row.id)['layoutItemVSizing']).toBe('fix');
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/"Row" is now empty: Penpot keeps a hugging board at its last size as fixed/);
    expect(w).toMatch(/height fixed at 150×60/);
    expect(w).toMatch(/edit set \{ layoutItemVSizing: 'auto' \}/);
  });
});
