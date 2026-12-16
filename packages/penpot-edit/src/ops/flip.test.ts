import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, rect, rotatedRect, roundTrip, seed, text } from './test-helpers.ts';
import type { Uuid } from '../types.ts';

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 100, y: 100, width: 400, height: 300 });
  const kid = rect({
    name: 'Kid',
    parentId: board.id,
    frameId: board.id,
    x: 120,
    y: 130,
    width: 50,
    height: 40,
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
  const a = rect({ name: 'A', x: 600, y: 100, width: 20, height: 20 });
  const b = rect({ name: 'B', x: 700, y: 100, width: 40, height: 20 });
  seed(f, p, [board, kid, rot, t, a, b]);
  return { f, p, board, kid, rot, t, a, b };
}

const edit = (s: ReturnType<typeof scene>, ops: unknown[]) =>
  planEdit(s.f, { pageId: s.p, ops: ops as never });

describe('flip', () => {
  it('horizontal flip of one layer: same box, flipX on, transform mirrored', () => {
    const s = scene();
    const plan = edit(s, [{ op: 'flip', ids: s.a.id, axis: 'horizontal' }]);
    const a = obj(roundTrip(s.f, plan), s.p, s.a.id);
    expect(a.selrect).toMatchObject({ x: 600, y: 100, width: 20, height: 20 });
    expect(a.flipX).toBe(true);
    expect(a.flipY ?? false).toBe(false);
    expect(a.transform).toMatchObject({ a: -1, d: 1 });
    // points[0] is the visual top-left of the unflipped box: now on the right
    expect(a.points[0]).toEqual({ x: 620, y: 100 });
    expect(a.rotation ?? 0).toBe(0);
  });

  it('flipping a board mirrors its children with it (Penpot keeps the parent transform for them)', () => {
    const s = scene();
    const plan = edit(s, [{ op: 'flip', ids: s.board.id, axis: 'horizontal' }]);
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.board.id).flipX).toBe(true);
    const kid = obj(post, s.p, s.kid.id);
    // 20 from the left edge of a 400-wide board → 20 from its right edge
    expect(kid.selrect).toMatchObject({ x: 430, y: 130, width: 50, height: 40 });
    expect(kid.flipX).toBe(true);
    // a rotated child: rotation negated (adjust-shape-flips), flipX toggled
    const rot = obj(post, s.p, s.rot.id);
    expect(rot.flipX).toBe(true);
    close(rot.rotation, 330);
    // text: box mirrored, position-data follows the box
    const t = obj(post, s.p, s.t.id);
    expect(t.selrect).toMatchObject({ x: 410, y: 250 });
    expect(t.positionData[0].x - t.selrect.x).toBeCloseTo(
      (s.t as any).positionData[0].x - (s.t as any).selrect.x,
    );
  });

  it('a board nested off the mirror axis takes its own children with it', () => {
    const f = makeFile();
    const p = f.pageId;
    const outer = frame({ name: 'Outer', x: 0, y: 0, width: 272, height: 152 });
    const inner = frame({
      name: 'Inner',
      parentId: outer.id,
      frameId: outer.id,
      x: 16,
      y: 56,
      width: 60,
      height: 40,
    });
    const leaf = rect({
      name: 'Leaf',
      parentId: inner.id,
      frameId: inner.id,
      x: 16,
      y: 56,
      width: 60,
      height: 40,
    });
    seed(f, p, [outer, inner, leaf]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [{ op: 'flip', ids: outer.id, axis: 'horizontal' }],
    });
    const post = roundTrip(f, plan);
    // mirrored across x = 136: 16..76 → 196..256, the leaf still inside its board
    expect(obj(post, p, inner.id).selrect).toMatchObject({ x: 196, width: 60 });
    expect(obj(post, p, leaf.id).selrect).toMatchObject({ x: 196, width: 60 });
    expect(obj(post, p, leaf.id).flipX).toBe(true);
    expect(plan.warnings.join('\n')).not.toMatch(/outside board/);
  });

  it('several layers flip together across the centre of the box around them', () => {
    const s = scene();
    const plan = edit(s, [{ op: 'flip', ids: [s.a.id, s.b.id], axis: 'horizontal' }]);
    const post = roundTrip(s.f, plan);
    // box 600..740: A (600..620) lands at 720..740, B (700..740) at 600..640
    expect(obj(post, s.p, s.a.id).selrect).toMatchObject({ x: 720, width: 20 });
    expect(obj(post, s.p, s.b.id).selrect).toMatchObject({ x: 600, width: 40 });
  });

  it('vertical flip toggles flipY; flipping twice is back to the start', () => {
    const s = scene();
    const once = edit(s, [{ op: 'flip', ids: s.rot.id, axis: 'vertical' }]);
    const r1 = obj(roundTrip(s.f, once), s.p, s.rot.id);
    expect(r1.flipY).toBe(true);
    close(r1.rotation, 330);
    const twice = edit(s, [
      { op: 'flip', ids: s.rot.id, axis: 'vertical' },
      { op: 'flip', ids: s.rot.id, axis: 'vertical' },
    ]);
    const r2 = obj(roundTrip(s.f, twice), s.p, s.rot.id);
    expect(!!r2.flipY).toBe(false);
    close(r2.rotation, 30);
    for (let i = 0; i < 4; i++) {
      close(r2.points[i].x, (s.rot as any).points[i].x);
      close(r2.points[i].y, (s.rot as any).points[i].y);
    }
  });

  it('refuses an unknown axis', () => {
    const s = scene();
    expect(() => edit(s, [{ op: 'flip', ids: s.a.id, axis: 'x' }])).toThrow(
      /axis: expected 'horizontal'/,
    );
  });
});

describe('set flipX / flipY', () => {
  it('mirrors the layer on its own axis when the flag differs, keeps its rotation', () => {
    const s = scene();
    const plan = edit(s, [{ op: 'set', ids: s.rot.id, props: { flipX: true } }]);
    const r = obj(roundTrip(s.f, plan), s.p, s.rot.id);
    expect(r.flipX).toBe(true);
    close(r.rotation, 30);
    close(r.selrect.x, (s.rot as any).selrect.x);
    close(r.selrect.width, 60);
  });

  it('a layer that already has the flag is left alone; false flips it back', () => {
    const s = scene();
    const on = roundTrip(s.f, edit(s, [{ op: 'set', ids: s.a.id, props: { flipX: true } }]));
    const again = planEdit(on, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.a.id, props: { flipX: true } }],
    });
    expect(again.changes).toEqual([]);
    const off = planEdit(on, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.a.id, props: { flipX: false } }],
    });
    const a = obj(roundTrip(on, off), s.p, s.a.id);
    expect(!!a.flipX).toBe(false);
    expect(a.transform).toMatchObject({ a: 1, d: 1 });
  });

  it('refuses a non-boolean and points CSS-ish names at the right prop', () => {
    const s = scene();
    expect(() => edit(s, [{ op: 'set', ids: s.a.id, props: { flipX: 'yes' } }])).toThrow(
      /props.flipX: expected true or false/,
    );
    expect(() => edit(s, [{ op: 'set', ids: s.a.id, props: { flip: true } }])).toThrow(
      /flipX \/ flipY/,
    );
  });
});

describe('board guides follow their board', () => {
  it('a move shifts the guides of the moved board on their axis', () => {
    const s = scene();
    const page = s.f.data.pagesIndex[s.p] as any;
    const gx = 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid;
    const gy = 'aaaaaaaa-0000-4000-8000-000000000002' as Uuid;
    const free = 'aaaaaaaa-0000-4000-8000-000000000003' as Uuid;
    page.guides = {
      [gx]: { id: gx, axis: 'x', position: 150, frameId: s.board.id },
      [gy]: { id: gy, axis: 'y', position: 120, frameId: s.board.id },
      [free]: { id: free, axis: 'x', position: 10 },
    };
    const plan = edit(s, [{ op: 'move', ids: s.board.id, dx: 30, dy: -10 }]);
    const post = roundTrip(s.f, plan);
    const g = (post.data.pagesIndex[s.p] as any).guides;
    expect(g[gx].position).toBe(180);
    expect(g[gy].position).toBe(110);
    expect(g[free].position).toBe(10);
  });
});

describe('set grids (board layout grids)', () => {
  it('flat or Penpot form, defaults filled as the editor; [] removes them; not on non-boards', () => {
    const s = scene();
    const plan = edit(s, [
      {
        op: 'set',
        ids: [s.board.id, s.a.id],
        props: {
          grids: [
            { type: 'column', size: 4, gutter: 16, margin: 24, color: '#0000FF' },
            { type: 'square', size: 8 },
            {
              type: 'row',
              display: false,
              params: {
                size: 3,
                type: 'center',
                itemLength: 40,
                gutter: 10,
                margin: 0,
                color: { color: '#00FF00', opacity: 0.5 },
              },
            },
          ],
        },
      },
    ]);
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.board.id).grids).toEqual([
      {
        type: 'column',
        display: true,
        params: {
          size: 4,
          type: 'stretch',
          itemLength: null,
          gutter: 16,
          margin: 24,
          color: { color: '#0000FF', opacity: 0.1 },
        },
      },
      {
        type: 'square',
        display: true,
        params: { size: 8, color: { color: '#59B9E2', opacity: 0.4 } },
      },
      {
        type: 'row',
        display: false,
        params: {
          size: 3,
          type: 'center',
          itemLength: 40,
          gutter: 10,
          margin: 0,
          color: { color: '#00FF00', opacity: 0.5 },
        },
      },
    ]);
    expect(obj(post, s.p, s.a.id).grids).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/grids not set on "A": only boards have layout grids/);
    const off = planEdit(post, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.board.id, props: { grids: [] } }],
    });
    expect(obj(roundTrip(post, off), s.p, s.board.id).grids).toEqual([]);
  });

  it('the page default grid of that type is the base (set-default-grid)', () => {
    const s = scene();
    (s.f.data.pagesIndex[s.p] as any).defaultGrids = {
      column: {
        size: 6,
        type: 'left',
        gutter: 20,
        margin: 10,
        itemLength: 60,
        color: { color: '#111111', opacity: 0.2 },
      },
    };
    const plan = edit(s, [{ op: 'set', ids: s.board.id, props: { grids: [{ type: 'column' }] } }]);
    expect(obj(roundTrip(s.f, plan), s.p, s.board.id).grids[0].params).toEqual({
      size: 6,
      type: 'left',
      gutter: 20,
      margin: 10,
      itemLength: 60,
      color: { color: '#111111', opacity: 0.2 },
    });
  });

  it('refuses unknown keys, bad types and an invalid count', () => {
    const s = scene();
    const bad = (g: unknown) => () =>
      edit(s, [{ op: 'set', ids: s.board.id, props: { grids: g } }]);
    expect(bad({ type: 'column' })).toThrow(/expected a list of grids/);
    expect(bad([{ type: 'columns' }])).toThrow(/type: expected 'column', 'row' or 'square'/);
    expect(bad([{ type: 'column', columns: 4 }])).toThrow(/unknown key\(s\) columns/);
    expect(bad([{ type: 'column', size: 0 }])).toThrow(/props.grids\[0\]/);
    expect(bad([{ type: 'square', align: 'left' }])).toThrow(/square grid has no alignment/);
  });
});

describe('set pluginData (shapes)', () => {
  it('one set-plugin-data per changed key, merged; null removes; undo restores', () => {
    const s = scene();
    // removing a key leaves its namespace map (Penpot's `dissoc`): start with it so undo is exact
    obj(s.f, s.p, s.a.id).pluginData = { 'shared/my-plugin': {} };
    obj(s.f, s.p, s.b.id).pluginData = { 'shared/my-plugin': {} };
    const plan = edit(s, [
      {
        op: 'set',
        ids: [s.a.id, s.b.id],
        props: { pluginData: { 'my-plugin': { role: 'cta', n: '1' } } },
      },
    ]);
    expect(plan.changes.map((c) => c.type)).toEqual(Array(4).fill('set-plugin-data'));
    expect(plan.changes[0]).toMatchObject({
      objectType: 'shape',
      pageId: s.p,
      objectId: s.a.id,
      // what a plugin's getSharedPluginData('my-plugin', key) reads
      namespace: 'shared/my-plugin',
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.a.id).pluginData).toEqual({
      'shared/my-plugin': { role: 'cta', n: '1' },
    });
    const next = planEdit(post, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.a.id,
          props: { pluginData: { 'my-plugin': { role: 'cta', n: null } } },
        },
      ],
    });
    expect(next.changes).toHaveLength(1);
    expect(obj(roundTrip(post, next), s.p, s.a.id).pluginData).toEqual({
      'shared/my-plugin': { role: 'cta' },
    });
  });
});
