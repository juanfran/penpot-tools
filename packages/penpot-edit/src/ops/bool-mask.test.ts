import { describe, expect, it } from 'vitest';
import { boolShapeContent, parsePathContent } from '@penpot-tools/penpot-geom';
import { applyChanges } from '../apply/index.ts';
import { invertChangesWithReport } from '../inverse.ts';
import type { Uuid } from '../types.ts';
import { PlanError } from './context.ts';
import { planEdit } from './plan.ts';
import {
  circle,
  frame,
  groupOf,
  makeFile,
  obj,
  objectsOf,
  rect,
  roundTrip,
  seed,
  text,
} from './test-helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const inBoard = { parentId: board.id, frameId: board.id };
  const a = rect({
    name: 'A',
    ...inBoard,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
  } as never);
  const b = circle({
    name: 'B',
    ...inBoard,
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    fills: [{ fillColor: '#00ff00', fillOpacity: 1 }],
  });
  const c = rect({ name: 'C', ...inBoard, x: 200, y: 0, width: 50, height: 50 } as never);
  const gx = rect({ name: 'gx', ...inBoard, x: 200, y: 100, width: 40, height: 40 } as never);
  const gy = circle({ name: 'gy', ...inBoard, x: 220, y: 120, width: 40, height: 40 });
  const g = groupOf([gx, gy], { name: 'G', ...inBoard });
  gx.parentId = g.id;
  gy.parentId = g.id;
  const label = text({
    name: 'Label',
    text: 'Hi',
    ...inBoard,
    x: 300,
    y: 0,
    width: 50,
    height: 20,
  });
  seed(f, p, [board, a, b, c, g, gx, gy, label]);
  return { f, p, board, a, b, c, g, gx, gy, label };
}

const kids = (file: any, p: Uuid, id: Uuid) => obj(file, p, id).shapes as Uuid[];

describe('boolean', () => {
  it('wraps siblings in a bool above the head, style from the top shape, content computed', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.b.id, s.a.id], type: 'union' }],
    });
    const post = roundTrip(s.f, plan);
    const id = plan.results[0]!.created[0]!;
    const bool = obj(post, s.p, id);
    expect(bool).toMatchObject({
      type: 'bool',
      boolType: 'union',
      name: 'Union',
      parentId: s.board.id,
      frameId: s.board.id,
      shapes: [s.a.id, s.b.id],
      fills: [{ fillColor: '#00ff00', fillOpacity: 1 }],
    });
    expect(bool.selrect).toMatchObject({ x: 0, y: 0, width: 150, height: 150 });
    expect(parsePathContent(bool.content).length).toBeGreaterThan(4);
    // where B (the head) was
    expect(kids(post, s.p, s.board.id).indexOf(id)).toBe(0);
    expect(plan.changes.some((c) => c.type === 'reg-objects')).toBe(true);
    // the local replica is exact: nothing approximate
    expect(plan.warnings.filter((w) => /approximate/.test(w))).toEqual([]);
  });

  it('difference takes its style from the bottom shape and keeps it below', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'difference', name: 'Cut' }],
    });
    const post = roundTrip(s.f, plan);
    const bool = obj(post, s.p, plan.results[0]!.created[0]!);
    expect(bool).toMatchObject({
      name: 'Cut',
      boolType: 'difference',
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    });
    expect(bool.selrect).toMatchObject({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('changes the type of a bool, and its content follows (undo restores it)', () => {
    const s = scene();
    const made = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'union' }],
    });
    const f2 = structuredClone(s.f);
    applyChanges(f2, made.changes);
    const id = made.results[0]!.created[0]!;
    const plan = planEdit(f2, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: id, type: 'intersection' }],
    });
    const post = roundTrip(f2, plan);
    const bool = obj(post, s.p, id);
    expect(bool.boolType).toBe('intersection');
    expect(bool.selrect).toMatchObject({ x: 50, y: 50, width: 50, height: 50 });
    // same type again: nothing to do
    const same = planEdit(f2, { pageId: s.p, ops: [{ op: 'boolean', ids: id, type: 'union' }] });
    expect(same.changes).toEqual([]);
  });

  it('undo of a type change restores content another algorithm stored (the WASM editor)', () => {
    const s = scene();
    const made = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'union' }],
    });
    const f2 = structuredClone(s.f);
    applyChanges(f2, made.changes);
    const id = made.results[0]!.created[0]!;
    const bool = objectsOf(f2, s.p)[id] as any;
    bool.content = 'M0.0,0.0L150.0,0.0L150.0,150.0L0.0,150.0Z';
    roundTrip(
      f2,
      planEdit(f2, { pageId: s.p, ops: [{ op: 'boolean', ids: id, type: 'exclude' }] }),
    );
  });

  it('a boolean is stored as the version of the file computes it', () => {
    const run = (migrations: string[]) => {
      const f = { ...makeFile(), migrations };
      const a = rect({ name: 'a', x: 300, y: 400, width: 20, height: 20 });
      const b = rect({ name: 'b', x: 380, y: 400, width: 20, height: 20 });
      const g = groupOf([a, b], { name: 'G' });
      a.parentId = g.id;
      b.parentId = g.id;
      seed(f, f.pageId, [g, a, b]);
      const plan = planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'boolean', ids: g.id, type: 'intersection' }],
      });
      return obj(roundTrip(f, plan), f.pageId, g.id).selrect;
    };
    // the shapes do not meet: at the page's origin before 2.21, else where the group was
    expect(run([])).toMatchObject({ x: 0, y: 0 });
    expect(run(['0045-convert-component-overrides'])).toMatchObject({ x: 349.995, y: 409.995 });
  });

  it.each([[[]], [['0045-convert-component-overrides']]])(
    'two changes of a boolean whose shapes do not meet are undone one by one (%j)',
    (migrations: string[]) => {
      const f = { ...makeFile(), migrations };
      const a = rect({ name: 'a', x: 300, y: 400, width: 20, height: 20 });
      const b = rect({ name: 'b', x: 380, y: 400, width: 20, height: 20 });
      const g = groupOf([a, b], { name: 'G' });
      a.parentId = g.id;
      b.parentId = g.id;
      seed(f, f.pageId, [g, a, b]);
      for (const next of [
        { op: 'boolean', ids: g.id, type: 'difference' },
        { op: 'move', ids: b.id, dx: -70 },
        { op: 'delete', ids: b.id },
      ]) {
        const first = planEdit(f, {
          pageId: f.pageId,
          ops: [{ op: 'boolean', ids: g.id, type: 'intersection' }],
        });
        const f2 = roundTrip(f, first);
        roundTrip(f2, planEdit(f2, { pageId: f.pageId, ops: [next as never] }));
      }
      // two in one write: exact too, so nothing to warn about
      const f3 = roundTrip(
        f,
        planEdit(f, {
          pageId: f.pageId,
          ops: [{ op: 'boolean', ids: g.id, type: 'intersection' }],
        }),
      );
      const both = planEdit(f3, {
        pageId: f.pageId,
        ops: [
          { op: 'boolean', ids: g.id, type: 'union' },
          { op: 'move', ids: b.id, dx: -10 },
        ],
      });
      roundTrip(f3, both);
      expect(invertChangesWithReport(f3, both.changes).inexact).toEqual([]);
    },
  );

  it('turns a group into a bool (group-to-bool)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: s.g.id, type: 'exclude' }],
    });
    expect(plan.results[0]!.created).toEqual([s.g.id]);
    const post = roundTrip(s.f, plan);
    const g = obj(post, s.p, s.g.id);
    expect(g).toMatchObject({ type: 'bool', boolType: 'exclude', shapes: [s.gx.id, s.gy.id] });
    const lookup = (i: string) => objectsOf(post, s.p)[i] as never;
    expect(parsePathContent(g.content)).toEqual(boolShapeContent(g as never, lookup));
  });

  it('refuses boards, texts, a single plain shape, shapes of different parents', () => {
    const s = scene();
    const run = (ops: unknown[]) => () => planEdit(s.f, { pageId: s.p, ops: ops as never });
    expect(run([{ op: 'boolean', ids: [s.a.id, s.label.id], type: 'union' }])).toThrow(/text/);
    expect(run([{ op: 'boolean', ids: [s.a.id], type: 'union' }])).toThrow(/at least two/);
    expect(run([{ op: 'boolean', ids: [s.a.id, s.gx.id], type: 'union' }])).toThrow(/parent/);
    expect(run([{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'xor' }])).toThrow(PlanError);
    const f = makeFile();
    const b1 = frame({ name: 'B1', x: 0, y: 0, width: 10, height: 10 });
    const r = rect({ name: 'r', x: 0, y: 0, width: 10, height: 10 });
    seed(f, f.pageId, [b1, r]);
    expect(() =>
      planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'boolean', ids: [b1.id, r.id], type: 'union' }],
      }),
    ).toThrow(/board/);
  });

  it('moving a child of a bool recomputes its content locally (no approximate replica)', () => {
    const s = scene();
    const made = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'union' }],
    });
    const f2 = structuredClone(s.f);
    applyChanges(f2, made.changes);
    const id = made.results[0]!.created[0]!;
    const plan = planEdit(f2, { pageId: s.p, ops: [{ op: 'move', ids: s.b.id, dx: 50 }] });
    const post = roundTrip(f2, plan);
    expect(obj(post, s.p, id).selrect).toMatchObject({ x: 0, width: 200 });
    expect(plan.warnings.filter((w) => /approximate/.test(w))).toEqual([]);
  });
});

describe('mask / unmask', () => {
  it('groups the siblings as "Mask", masked by the bottom one', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'mask', ids: [s.c.id, s.a.id] }] });
    const post = roundTrip(s.f, plan);
    const id = plan.results[0]!.created[0]!;
    const g = obj(post, s.p, id);
    expect(g).toMatchObject({
      type: 'group',
      name: 'Mask',
      maskedGroup: true,
      x: 0,
      y: 0,
      width: 100,
    });
    expect(g.shapes[0]).toBe(s.a.id);
    expect(g.selrect).toEqual(obj(post, s.p, s.a.id).selrect);
    expect(obj(post, s.p, s.c.id)).toMatchObject({ constraintsH: 'scale', constraintsV: 'scale' });
  });

  it('masks an existing group in place, and unmask restores its box', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'mask', ids: s.g.id }] });
    expect(plan.results[0]!.created).toEqual([s.g.id]);
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.g.id)).toMatchObject({ maskedGroup: true, width: 40, height: 40 });
    const un = planEdit(post, { pageId: s.p, ops: [{ op: 'unmask', ids: s.g.id }] });
    const back = roundTrip(post, un);
    expect(obj(back, s.p, s.g.id).maskedGroup).toBeUndefined();
    expect(obj(back, s.p, s.g.id)).toMatchObject({ width: 60, height: 60 });
    // already masked: only the name (when given) changes
    const renamed = planEdit(post, {
      pageId: s.p,
      ops: [{ op: 'mask', ids: s.g.id, name: 'Clipped' }],
    });
    expect(renamed.changes).toHaveLength(1);
    expect(obj(roundTrip(post, renamed), s.p, s.g.id).name).toBe('Clipped');
    // not masked: warned, nothing written
    const again = planEdit(s.f, { pageId: s.p, ops: [{ op: 'unmask', ids: s.g.id }] });
    expect(again.changes).toEqual([]);
    expect(again.warnings.join('\n')).toMatch(/not a masked group/);
  });
});

describe('flatten', () => {
  it('a bool becomes a path with its content; its children are deleted', () => {
    const s = scene();
    const made = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'boolean', ids: [s.a.id, s.b.id], type: 'difference' }],
    });
    const f2 = structuredClone(s.f);
    applyChanges(f2, made.changes);
    const id = made.results[0]!.created[0]!;
    const before = obj(f2, s.p, id);
    const plan = planEdit(f2, { pageId: s.p, ops: [{ op: 'flatten', ids: id }] });
    const post = roundTrip(f2, plan);
    const p = obj(post, s.p, id);
    expect(p.type).toBe('path');
    expect(p.boolType).toBeUndefined();
    expect(p.shapes ?? []).toEqual([]);
    expect(objectsOf(post, s.p)[s.a.id]).toBeUndefined();
    expect(parsePathContent(p.content)).toEqual(parsePathContent(before.content));
  });

  it('rects and ellipses become paths of the same outline; groups and texts are refused', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'flatten', ids: [s.c.id, s.b.id] }] });
    const post = roundTrip(s.f, plan);
    const c = obj(post, s.p, s.c.id);
    expect(c).toMatchObject({ type: 'path', selrect: obj(s.f, s.p, s.c.id).selrect });
    expect(c.x).toBeUndefined();
    expect(parsePathContent(c.content)[0]).toMatchObject({
      command: 'move-to',
      params: { x: 200, y: 0 },
    });
    expect(obj(post, s.p, s.b.id).type).toBe('path');
    const run = (id: Uuid) => () =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'flatten', ids: id }] });
    expect(run(s.g.id)).toThrow(/boolean first/);
    expect(run(s.label.id)).toThrow(/only booleans/);
  });
});
