import { describe, expect, it } from 'vitest';
import { computeShapeGeometry, parsePathContent } from '@penpot-tools/penpot-geom';
import { planEdit } from './plan.ts';
import {
  frame,
  groupOf,
  makeFile,
  obj,
  path,
  rect,
  rotatedRect,
  roundTrip,
  seed,
  text,
} from './test-helpers.ts';
import { group } from '../testing/index.ts';
import type { Uuid } from '../types.ts';

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 100, y: 100, width: 400, height: 300 });
  const inner = frame({
    name: 'Inner',
    parentId: board.id,
    frameId: board.id,
    x: 120,
    y: 120,
    width: 100,
    height: 100,
  });
  const deep = rect({
    name: 'Deep',
    parentId: inner.id,
    frameId: inner.id,
    x: 130,
    y: 130,
    width: 20,
    height: 20,
  });
  const r1 = rect({
    name: 'R1',
    parentId: board.id,
    frameId: board.id,
    x: 300,
    y: 300,
    width: 50,
    height: 50,
  });
  const rot = rotatedRect({
    name: 'Rot',
    parentId: board.id,
    frameId: board.id,
    x: 250,
    y: 150,
    width: 60,
    height: 30,
    rotation: 30,
  });
  const pth = path({
    name: 'P',
    parentId: board.id,
    frameId: board.id,
    d: 'M110,110L150,110L150,140Z',
  });
  const t = text({
    name: 'T',
    text: 'Hello',
    parentId: board.id,
    frameId: board.id,
    x: 110,
    y: 250,
    width: 80,
    height: 20,
  });
  const a = rect({
    name: 'GA',
    parentId: board.id,
    frameId: board.id,
    x: 400,
    y: 120,
    width: 20,
    height: 20,
  });
  const b = rect({
    name: 'GB',
    parentId: board.id,
    frameId: board.id,
    x: 440,
    y: 160,
    width: 20,
    height: 20,
  });
  const g = groupOf([a, b], { name: 'G', parentId: board.id, frameId: board.id });
  a.parentId = g.id;
  b.parentId = g.id;
  seed(f, p, [board, inner, deep, r1, rot, pth, t, g, a, b]);
  return { f, p, board, inner, deep, r1, rot, pth, t, g, a, b };
}

describe('move', () => {
  it('moves a board and every descendant (absolute coordinates), undo restores', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move', ids: s.board.id, dx: 10, dy: -5 }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.board.id).x).toBe(110);
    expect(obj(post, s.p, s.deep.id).selrect).toMatchObject({ x: 140, y: 125, x2: 160 });
    expect(obj(post, s.p, s.deep.id).points[0]).toEqual({ x: 140, y: 125 });
    // rotated child keeps its transform and rotation, points translated
    const rot = obj(post, s.p, s.rot.id);
    expect(rot.transform).toEqual(s.rot.transform);
    expect(rot.rotation).toBe(30);
    close(rot.points[0].x, (s.rot.points as any)[0].x + 10);
    // path content moved
    const seg = parsePathContent(obj(post, s.p, s.pth.id).content);
    expect(seg[0]).toMatchObject({ params: { x: 120, y: 105 } });
    // text position-data moved with it
    expect(obj(post, s.p, s.t.id).positionData[0]).toMatchObject({ x: 120, y: 262 });
    // group selrect recomputed
    expect(obj(post, s.p, s.g.id).selrect).toMatchObject({ x: 410, y: 115 });
    expect(plan.diff.filter((d) => d.kind === 'modified').length).toBeGreaterThan(8);
    expect(plan.atomic).toBe(true); // a batch is all or nothing by default
    expect(plan.preconditions.find((c) => c.shapeId === s.board.id)?.attrs).toContain('selrect');
  });

  it('absolute x/y are relative to the parent board by default', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'move', ids: s.r1.id, x: 0, y: 10 }] });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.r1.id).selrect).toMatchObject({ x: 100, y: 110 });
    const plan2 = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move', ids: s.r1.id, x: 0, relativeTo: 'page' }],
    });
    expect(obj(roundTrip(s.f, plan2), s.p, s.r1.id).selrect).toMatchObject({ x: 0, y: 300 });
  });

  it('moving a group child recomputes the group', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'move', ids: s.b.id, dx: 20, dy: 0 }] }),
    );
    expect(obj(post, s.p, s.g.id).selrect).toMatchObject({ x: 400, width: 80 });
  });

  it('a parent and its child in one move: the child is not moved twice', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'move', ids: [s.inner.id, s.deep.id], dx: 5 }] }),
    );
    expect(obj(post, s.p, s.deep.id).x).toBe(135);
  });

  it('in a flex board a move becomes a reorder, with a warning', () => {
    const f = makeFile();
    const p = f.pageId;
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 300,
      height: 50,
      layout: 'flex',
      layoutFlexDir: 'row',
    });
    // flow order is the reverse of `shapes`: A (x=0) B (x=100) C (x=200)
    const c = rect({
      name: 'C',
      parentId: row.id,
      frameId: row.id,
      x: 200,
      y: 0,
      width: 50,
      height: 50,
    });
    const b = rect({
      name: 'B',
      parentId: row.id,
      frameId: row.id,
      x: 100,
      y: 0,
      width: 50,
      height: 50,
    });
    const a = rect({
      name: 'A',
      parentId: row.id,
      frameId: row.id,
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });
    seed(f, p, [row, c, b, a]);
    const plan = planEdit(f, { pageId: p, ops: [{ op: 'move', ids: a.id, dx: 160 }] });
    const post = roundTrip(f, plan);
    expect(obj(post, p, row.id).shapes).toEqual([c.id, a.id, b.id]); // flow: B A C
    expect(obj(post, p, a.id).x).toBe(0); // geometry left to the layout
    expect(plan.warnings.join('\n')).toMatch(/move became a reorder/);
    const none = planEdit(f, { pageId: p, ops: [{ op: 'move', ids: a.id, dx: 10 }] });
    expect(none.changes).toEqual([]);
    expect(none.warnings.join('\n')).toMatch(/does not change its place in the flow/);
  });
});

describe('resize', () => {
  it('anchors: top-left (default), center, bottom-right', () => {
    const s = scene();
    const tl = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'resize', ids: s.r1.id, width: 100 }] }),
    );
    expect(obj(tl, s.p, s.r1.id).selrect).toMatchObject({ x: 300, y: 300, width: 100, height: 50 });
    const c = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'resize', ids: s.r1.id, width: 100, height: 100, anchor: 'center' }],
      }),
    );
    expect(obj(c, s.p, s.r1.id).selrect).toMatchObject({ x: 275, y: 275, width: 100 });
    const br = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'resize', ids: s.r1.id, width: 10, height: 10, anchor: 'bottom-right' }],
      }),
    );
    expect(obj(br, s.p, s.r1.id).selrect).toMatchObject({ x: 340, y: 340 });
  });

  it('a rotated shape keeps its rotation and its top-left corner', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'resize', ids: s.rot.id, width: 120 }] }),
    );
    const r = obj(post, s.p, s.rot.id);
    expect(r.rotation).toBe(30);
    close(r.points[0].x, (s.rot.points as any)[0].x);
    close(r.points[0].y, (s.rot.points as any)[0].y);
    close(r.selrect.width, 120);
  });

  it('keepAspect (or proportionLock) fills the missing side', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'resize', ids: s.rot.id, width: 120, keepAspect: true }],
      }),
    );
    close(obj(post, s.p, s.rot.id).selrect.height, 60);
  });

  it('board children follow their constraints', () => {
    const f = makeFile();
    const p = f.pageId;
    const board = frame({ name: 'B', x: 0, y: 0, width: 100, height: 100 });
    const left = rect({
      name: 'L',
      parentId: board.id,
      frameId: board.id,
      x: 10,
      y: 10,
      width: 10,
      height: 10,
    });
    const right = rect({
      name: 'R',
      parentId: board.id,
      frameId: board.id,
      x: 80,
      y: 10,
      width: 10,
      height: 10,
      constraintsH: 'right',
    });
    const stretch = rect({
      name: 'S',
      parentId: board.id,
      frameId: board.id,
      x: 10,
      y: 50,
      width: 80,
      height: 10,
      constraintsH: 'leftright',
    });
    const scaled = rect({
      name: 'K',
      parentId: board.id,
      frameId: board.id,
      x: 50,
      y: 80,
      width: 10,
      height: 10,
      constraintsH: 'scale',
      constraintsV: 'bottom',
    });
    const center = rect({
      name: 'C',
      parentId: board.id,
      frameId: board.id,
      x: 45,
      y: 30,
      width: 10,
      height: 10,
      constraintsH: 'center',
    });
    seed(f, p, [board, left, right, stretch, scaled, center]);
    const post = roundTrip(
      f,
      planEdit(f, { pageId: p, ops: [{ op: 'resize', ids: board.id, width: 200, height: 150 }] }),
    );
    expect(obj(post, p, left.id).selrect).toMatchObject({ x: 10, y: 10, width: 10 });
    expect(obj(post, p, right.id).selrect).toMatchObject({ x: 180, width: 10 });
    expect(obj(post, p, stretch.id).selrect).toMatchObject({ x: 10, width: 180 });
    expect(obj(post, p, scaled.id).selrect).toMatchObject({
      x: 100,
      width: 20,
      y: 130,
      height: 10,
    });
    expect(obj(post, p, center.id).selrect).toMatchObject({ x: 95 });
  });

  it('resizing a board lists the layers that will not follow (one line)', () => {
    const f = makeFile();
    const p = f.pageId;
    const board = frame({ name: 'Hero', x: 0, y: 0, width: 400, height: 200 });
    const kid = (o: Record<string, unknown>) => ({ parentId: board.id, frameId: board.id, ...o });
    const art = rect(kid({ name: 'Art', x: 300, y: 20, width: 100, height: 100 }));
    const pinned = rect(
      kid({ name: 'Pinned', x: 300, y: 130, width: 100, height: 20, constraintsH: 'right' }),
    );
    const icon = path({ ...kid({ name: 'Icon' }), d: 'M10 10 L30 30' });
    const chart = frame(kid({ name: 'Chart', x: 0, y: 150, width: 380, height: 40 }));
    const line = path({
      name: 'Line',
      parentId: chart.id,
      frameId: chart.id,
      d: 'M0 150 L380 190',
    });
    seed(f, p, [board, art, pinned, icon, chart, line]);
    const plan = planEdit(f, { pageId: p, ops: [{ op: 'resize', ids: board.id, width: 300 }] });
    expect(plan.warnings.filter((w) => /won't follow/.test(w))).toEqual([
      `op #0 (resize): "Hero" resized: 2 layer(s) won't follow: "Art" (constraint left: 100px past the right edge), "Chart" (constraint left: 80px past the right edge); set their constraintsH/V (edit set) or sizing`,
    ]);
    // in a flex board the layout places the items: only a large fixed vector is listed
    Object.assign(obj(f, p, board.id), { layout: 'flex', layoutFlexDir: 'column' });
    Object.assign(obj(f, p, chart.id), { layoutItemHSizing: 'fix' });
    const flex = planEdit(f, { pageId: p, ops: [{ op: 'resize', ids: board.id, width: 500 }] });
    expect(flex.warnings.filter((w) => /won't follow/.test(w))).toEqual([
      `op #0 (resize): "Hero" resized: 1 layer(s) won't follow: "Chart" (vector, keeps its 380px width); set their constraintsH/V (edit set) or sizing`,
    ]);
    // a move or an unchanged size reports nothing
    const same = planEdit(f, { pageId: p, ops: [{ op: 'resize', ids: board.id, height: 250 }] });
    expect(same.warnings.join('\n')).not.toMatch(/won't follow/);
  });

  it('a group scales its children; a text that changes size loses its position-data', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'resize', ids: s.g.id, width: 120, height: 120 },
        { op: 'resize', ids: s.t.id, width: 200 },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.a.id).selrect).toMatchObject({ x: 400, y: 120, width: 40, height: 40 });
    expect(obj(post, s.p, s.b.id).selrect).toMatchObject({ x: 480, y: 200 });
    expect(obj(post, s.p, s.g.id).selrect).toMatchObject({ width: 120, height: 120 });
    expect(obj(post, s.p, s.t.id).positionData).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/position-data\) is cleared/);
  });

  it('a group in a resized board follows its own constraints, its layers follow the group', () => {
    const f = makeFile();
    const p = f.pageId;
    const board = frame({ name: 'Hero', x: 0, y: 0, width: 200, height: 100 });
    const inBoard = { parentId: board.id, frameId: board.id };
    const box = { x: 10, y: 10, width: 60, height: 40 };
    const still = group({ name: 'Still', ...box, ...inBoard });
    const wide = group({ name: 'Wide', ...box, ...inBoard, constraintsH: 'leftright' });
    const leaf = (g: { id: Uuid }, x: number, o = {}) =>
      rect({ x, y: 10, width: 20, height: 40, parentId: g.id, frameId: board.id, ...o });
    const [a, b] = [leaf(still, 10), leaf(still, 50)];
    const [c, d] = [leaf(wide, 10), leaf(wide, 50, { constraintsH: 'right' })];
    seed(f, p, [board, still, a, b, wide, c, d]);
    const plan = planEdit(f, { pageId: p, ops: [{ op: 'resize', ids: board.id, width: 260 }] });
    const post = roundTrip(f, plan);
    const at = (s: { id: Uuid }) => obj(post, p, s.id).selrect;
    expect(at(still)).toMatchObject({ x: 10, width: 60 });
    expect([at(a), at(b)]).toMatchObject([
      { x: 10, width: 20 },
      { x: 50, width: 20 },
    ]);
    expect(at(wide)).toMatchObject({ x: 10, width: 120 });
    expect([at(c), at(d)]).toMatchObject([
      { x: 10, width: 40 },
      { x: 110, width: 20 },
    ]);
  });

  it('paths are rescaled in their content', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'resize', ids: s.pth.id, width: 80 }] }),
    );
    const seg = parsePathContent(obj(post, s.p, s.pth.id).content);
    expect(seg[1]).toMatchObject({ params: { x: 190, y: 110 } });
  });
});

describe('rotate', () => {
  it('rotates a shape around its centre (by / to)', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rotate', ids: s.r1.id, by: 45 }] }),
    );
    const want = computeShapeGeometry({ x: 300, y: 300, width: 50, height: 50, rotation: 45 });
    const r = obj(post, s.p, s.r1.id);
    expect(r.rotation).toBe(45);
    close(r.points[1].x, want.points[1].x);
    const to = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rotate', ids: s.rot.id, to: 90 }] }),
    );
    expect(obj(to, s.p, s.rot.id).rotation).toBe(90);
  });

  it('rotating a board turns its subtree around the board centre', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rotate', ids: s.board.id, by: 90 }] }),
    );
    // board centre (300, 250): R1 centre (325, 325) → (225, 275)
    const r = obj(post, s.p, s.r1.id);
    expect(r.rotation).toBe(90);
    close(r.selrect.x + r.selrect.width / 2, 225);
    close(r.selrect.y + r.selrect.height / 2, 275);
    expect(obj(post, s.p, s.board.id).rotation).toBe(90);
  });

  it('rejects ambiguous input', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rotate', ids: s.r1.id, by: 1, to: 2 }] }),
    ).toThrow(/exactly one of by or to/);
    expect(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'move', ids: s.r1.id }] })).toThrow(
      /dx\/dy or x\/y/,
    );
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'resize', ids: s.r1.id, width: -1 }] }),
    ).toThrow(/> 0/);
  });
});

describe('copies', () => {
  it('moving a copy root does not mark its children as overridden (ignoreGeometry)', () => {
    const s = scene();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    Object.assign(objs[s.inner.id]!, {
      componentId: s.board.id,
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: s.board.id,
    });
    Object.assign(objs[s.deep.id]!, { shapeRef: s.r1.id });
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move', ids: s.inner.id as Uuid, dx: 30 }],
    });
    const deepMod = plan.changes.find((c) => c.type === 'mod-obj' && c.id === s.deep.id) as any;
    expect(deepMod.operations.find((o: any) => o.attr === 'selrect').ignoreGeometry).toBe(true);
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.deep.id).touched).toBeUndefined();
    // moving only the child inside the copy is an override
    const plan2 = planEdit(s.f, { pageId: s.p, ops: [{ op: 'move', ids: s.deep.id, dx: 30 }] });
    expect(obj(roundTrip(s.f, plan2), s.p, s.deep.id).touched).toEqual(['geometry-group']);
  });
});
