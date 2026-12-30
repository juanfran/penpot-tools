import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import {
  circle,
  frame,
  groupOf,
  makeFile,
  obj,
  rect,
  roundTrip,
  seed,
  uuid,
} from './test-helpers.ts';
import type { Shape, Uuid } from '../types.ts';

const look = {
  fills: [{ fillColor: '#f2f2f2', fillOpacity: 1 }],
  r1: 12,
  r2: 12,
  r3: 12,
  r4: 12,
  strokes: [],
  opacity: 0.9,
};

function scene(panel: Shape, around: (panel: Shape, below: Shape) => Shape[] = (p) => [p]) {
  const f = makeFile();
  const p = f.pageId;
  const a = rect({ name: 'A', x: 20, y: 30, width: 10, height: 10 });
  const b = rect({ name: 'B', x: 90, y: 130, width: 40, height: 10 });
  const below = rect({ name: 'Below', x: 0, y: 0, width: 100, height: 100 });
  seed(f, p, [...around(panel, below), a, b]);
  const plan = () =>
    planEdit(f, { pageId: p, ops: [{ op: 'reparent', ids: [a.id, b.id], parent: panel.id }] });
  return { f, p, a: a.id, b: b.id, panel: panel.id, plan };
}

const panel = (extra = {}) =>
  rect({ name: 'Panel', x: 0, y: 0, width: 100, height: 100, ...look, ...extra } as never);

describe('reparent into a rectangle', () => {
  it('it becomes a board with the same id, box and paint; the layers stay where they are', () => {
    const s = scene(panel());
    const plan = s.plan();
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.panel)).toMatchObject({
      type: 'frame',
      ...look,
      x: 0,
      width: 100,
      showContent: true,
      shapes: [s.a, s.b],
    });
    expect(obj(post, s.p, s.b)).toMatchObject({
      parentId: s.panel,
      frameId: s.panel,
      x: 90,
      y: 130,
    });
    expect(plan.warnings.join()).toContain('was a rectangle, which holds no layers: it is now');
  });

  it('keeps its place: the layer order, and its grid cell', () => {
    const cell = uuid();
    const s = scene(panel(), (p, below) => {
      const grid = frame({ name: 'Grid', x: 0, y: 0, width: 200, height: 200, layout: 'grid' });
      Object.assign(grid, {
        layoutGridColumns: [{ type: 'flex', value: 1 }],
        layoutGridRows: [{ type: 'flex', value: 1 }],
        layoutGridCells: {
          [cell]: { id: cell, row: 1, column: 1, position: 'auto', shapes: [p.id] },
        },
      });
      for (const k of [p, below]) Object.assign(k, { parentId: grid.id, frameId: grid.id });
      return [grid, p, below];
    });
    const before = obj(s.f, s.p, s.panel)['parentId'] as Uuid;
    const order = obj(s.f, s.p, before)['shapes'];
    const post = roundTrip(s.f, s.plan());
    expect(obj(post, s.p, before)['shapes']).toEqual(order);
    expect((obj(post, s.p, before)['layoutGridCells'] as any)[cell].shapes).toEqual([s.panel]);
  });

  it('refused with how to get a board: a mask, a layer of a component, another type', () => {
    const inMask = (p: Shape, below: Shape) => {
      const g = groupOf([p, below], { name: 'G', maskedGroup: true });
      for (const k of [p, below]) Object.assign(k, { parentId: g.id });
      return [g, p, below];
    };
    const inMain = (p: Shape) => {
      const main = frame({ name: 'Main', x: 0, y: 0, width: 200, height: 200 });
      Object.assign(main, { mainInstance: true, componentRoot: true, componentId: main.id });
      Object.assign(p, { parentId: main.id, frameId: main.id });
      return [main, p];
    };
    for (const s of [
      scene(panel(), inMask),
      scene(panel(), inMain),
      scene(circle({ name: 'Panel', x: 0, y: 0, width: 100, height: 100 })),
    ])
      expect(() => s.plan()).toThrow(
        new RegExp(`Put it in a board first: \\{op:"wrap-in-board", ids:"${s.panel as Uuid}"\\}`),
      );
  });
});
