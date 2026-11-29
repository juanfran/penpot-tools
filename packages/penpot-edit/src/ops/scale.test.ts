/**
 * `edit resize` with `scale: true`: Penpot's scale-content (K) resize. The
 * subtree scales as a whole (constraints ignored) and its size-like
 * attributes with it; without it children follow their constraints.
 */
import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, path, rect, roundTrip, seed, text } from './test-helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({
    name: 'Spark',
    x: 0,
    y: 0,
    width: 80,
    height: 40,
    r1: 8,
    r2: 8,
    r3: 8,
    r4: 8,
    shadow: [
      {
        id: null,
        style: 'drop-shadow',
        offsetX: 0,
        offsetY: 4,
        blur: 8,
        spread: 0,
        hidden: false,
        color: { color: '#000000', opacity: 0.2 },
      },
    ],
    appliedTokens: { r1: 'radius.md' },
  });
  const line = path({
    name: 'Line',
    parentId: board.id,
    frameId: board.id,
    d: 'M0 40L80 0',
    strokes: [
      { strokeColor: '#126f69', strokeOpacity: 1, strokeWidth: 2, strokeAlignment: 'center' },
    ],
  });
  const label = text({
    name: 'Peak',
    parentId: board.id,
    frameId: board.id,
    x: 40,
    y: 20,
    width: 40,
    height: 20,
    text: 'Peak',
  });
  seed(f, p, [board, line, label]);
  return { f, p, board, line, label };
}

describe('resize with scale: true', () => {
  it('scales the subtree, stroke widths, radii, shadows and font sizes; tokens unbound with a warning', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'resize', ids: s.board.id, width: 40, scale: true }],
    });
    const post = roundTrip(s.f, plan);
    const b = obj(post, s.p, s.board.id);
    expect(b['selrect']).toMatchObject({ x: 0, y: 0, width: 40, height: 20 });
    expect([b['r1'], b['r4']]).toEqual([4, 4]);
    expect(b['shadow'][0]).toMatchObject({ offsetY: 2, blur: 4 });
    expect(b['appliedTokens']).toEqual({});
    expect(plan.warnings.join('\n')).toMatch(/1 token binding\(s\) removed.*r1 \(radius\.md\)/);
    const l = obj(post, s.p, s.line.id);
    expect(l['selrect']).toMatchObject({ x: 0, y: 0, width: 40, height: 20 });
    expect(l['strokes'][0].strokeWidth).toBe(1);
    const t = obj(post, s.p, s.label.id);
    expect(t['selrect']).toMatchObject({ x: 20, y: 10, width: 20, height: 10 });
    expect(t['growType']).toBe('fixed');
    const leaf = t['content'].children[0].children[0].children[0];
    expect(leaf.fontSize).toBe('7');
    expect(t['content'].children[0].children[0].fontSize).toBe('7');
    expect(t['positionData'][0]).toMatchObject({ x: 20, y: 18.5, width: 25, fontSize: '7' });
    expect(plan.warnings.join('\n')).not.toMatch(/position-data|line layout/);
  });

  it('height alone, from the centre', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'resize', ids: s.board.id, height: 80, scale: true, anchor: 'center' }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.board.id)['selrect']).toMatchObject({
      x: -40,
      y: -20,
      width: 160,
      height: 80,
    });
    expect(obj(post, s.p, s.line.id)['strokes'][0].strokeWidth).toBe(4);
  });

  it('accepts two sizes in the ratio up to rounding (half a pixel on the height)', () => {
    const s = scene();
    // 80×40 → width 50 gives 25; 25.4 is the rounded height of a caller
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'resize', ids: s.board.id, width: 50, height: 25.4, scale: true }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.board.id)['selrect']).toMatchObject({ width: 50, height: 25 });
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'resize', ids: s.board.id, width: 50, height: 26, scale: true }],
      }),
    ).toThrow(/scale keeps the proportions/);
  });

  it('refuses two sizes in another ratio', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'resize', ids: s.board.id, width: 40, height: 40, scale: true }],
      }),
    ).toThrow(/scale keeps the proportions/);
  });

  it('default (no scale): children follow their constraints, strokes keep their width', () => {
    const s = scene();
    const dot = rect({
      name: 'Dot',
      parentId: s.board.id,
      frameId: s.board.id,
      x: 70,
      y: 0,
      width: 10,
      height: 10,
      constraintsH: 'right',
    });
    seed(s.f, s.p, [dot]);
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'resize', ids: s.board.id, width: 40 }] }),
    );
    expect(obj(post, s.p, dot.id)['selrect']).toMatchObject({ x: 30, width: 10 });
    expect(obj(post, s.p, s.line.id)['strokes'][0].strokeWidth).toBe(2);
  });
});
