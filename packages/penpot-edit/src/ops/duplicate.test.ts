import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { readingOrder } from './props.ts';
import { PlanContext } from './context.ts';
import { frame, makeFile, obj, rect, roundTrip, seed, uuid } from './test-helpers.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

const DIRS = ['row', 'column', 'row-reverse', 'column-reverse'];

/** A board with A, B, C in its flow order, and an absolute layer Z over them. */
function scene(layout?: Record<string, unknown>) {
  const f = makeFile();
  const p = f.pageId;
  const nav = frame({ name: 'Nav', x: 100, y: 50, width: 400, height: 100, ...layout });
  const [a, b, c] = ['A', 'B', 'C'].map((name, i) =>
    rect({
      name,
      parentId: nav.id,
      frameId: nav.id,
      x: 100 + i * 30,
      y: 50,
      width: 20,
      height: 20,
    }),
  ) as [ReturnType<typeof rect>, ReturnType<typeof rect>, ReturnType<typeof rect>];
  if (layout?.['layout'] === 'grid') {
    const ids = [uuid(), uuid(), uuid(), uuid()];
    const cell = (n: number, shape?: { id: Uuid }) => ({
      id: ids[n - 1]!,
      row: Math.ceil(n / 2),
      column: n % 2 ? 1 : 2,
      rowSpan: 1,
      columnSpan: 1,
      position: 'auto',
      shapes: shape ? [shape.id] : [],
    });
    Object.assign(nav, {
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridRows: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: Object.fromEntries(
        [cell(1, a), cell(2, b), cell(3, c), cell(4)].map((x) => [x.id, x]),
      ),
    });
  }
  const reverse = String(layout?.['layoutFlexDir']).endsWith('reverse');
  const kids = layout && !reverse ? [c, b, a] : [a, b, c];
  seed(f, p, [nav, ...kids]);
  return { f, p, nav: nav.id, a: a.id, b: b.id, c: c.id };
}

/** The names in `nav` in the order they show in. */
const shown = (s: ReturnType<typeof scene>, file: ReplicaFile) =>
  readingOrder(new PlanContext(file, s.p), obj(file, s.p, s.nav)['shapes'] as Uuid[]).map(
    (id) => obj(file, s.p, id)['name'],
  );

const run = (s: ReturnType<typeof scene>, op: Record<string, unknown>) => {
  const plan = planEdit(s.f, {
    pageId: s.p,
    ops: [{ op: 'duplicate', name: '{name}{index}', ...op }] as never,
  });
  return { plan, file: roundTrip(s.f, plan), made: plan.results[0]!.created };
};

describe('duplicate in a layout: the copy goes right after its original', () => {
  for (const layoutFlexDir of DIRS) {
    it(layoutFlexDir, () => {
      const s = scene({ layout: 'flex', layoutFlexDir });
      const at = (op: Record<string, unknown>) => shown(s, run(s, op).file);
      expect(at({ ids: s.c })).toEqual(['A', 'B', 'C', 'C1']);
      expect(at({ ids: s.a, count: 2 })).toEqual(['A', 'A1', 'A2', 'B', 'C']);
      expect(at({ ids: [s.a, s.b] })).toEqual(['A', 'A1', 'B', 'B1', 'C']);
      expect(at({ ids: s.a, index: 0 })).toEqual(['A1', 'A', 'B', 'C']);
      expect(at({ ids: [s.a, s.b], index: -1 })).toEqual(['A', 'B', 'C', 'A1', 'B1']);
      expect(at({ ids: s.a, below: s.b, count: 2 })).toEqual(['A', 'B', 'A1', 'A2', 'C']);
      expect(at({ ids: s.c, above: s.a })).toEqual(['C1', 'A', 'B', 'C']);
    });
  }

  it('grid: the next cell; the ones after it move on, into a new row when it is full', () => {
    const s = scene({ layout: 'grid', layoutGridDir: 'row' });
    expect(shown(s, run(s, { ids: s.c }).file)).toEqual(['A', 'B', 'C', 'C1']);
    expect(shown(s, run(s, { ids: s.a }).file)).toEqual(['A', 'A1', 'B', 'C']);
    const full = run(s, { ids: s.b, count: 2 }).file;
    expect(shown(s, full)).toEqual(['A', 'B', 'B1', 'B2', 'C']);
    expect(obj(full, s.p, s.nav)['layoutGridRows']).toHaveLength(3);
    const there = run(s, { ids: s.a, cell: { row: 2, column: 2 } });
    expect(shown(s, there.file)).toEqual(['A', 'B', 'C', 'A1']);
  });

  it('x / y there are told to do nothing', () => {
    const s = scene({ layout: 'flex', layoutFlexDir: 'row' });
    expect(run(s, { ids: s.c, x: 0, y: 200 }).plan.warnings.join()).toMatch(
      /is placed by the layout of "Nav".*index, above or below/,
    );
  });
});

describe('duplicate in a plain board', () => {
  it('goes right above its original in the layers, as in Penpot; index / above / below as z-order', () => {
    const s = scene();
    const order = (op: Record<string, unknown>) => {
      const { file } = run(s, op);
      return (obj(file, s.p, s.nav)['shapes'] as Uuid[]).map((id) => obj(file, s.p, id)['name']);
    };
    expect(order({ ids: s.a })).toEqual(['A', 'A1', 'B', 'C']);
    expect(order({ ids: s.c, index: 0 })).toEqual(['C1', 'A', 'B', 'C']);
    expect(order({ ids: s.a, above: s.b })).toEqual(['A', 'B', 'A1', 'C']);
  });

  it('x / y place it as move does; further copies step by the same distance', () => {
    const s = scene();
    const at = (op: Record<string, unknown>) => {
      const r = run(s, op);
      return r.made.map((id) => [obj(r.file, s.p, id)['x'], obj(r.file, s.p, id)['y']]);
    };
    expect(at({ ids: s.a, x: 5, y: 20 })).toEqual([[105, 70]]);
    expect(at({ ids: s.a, y: 20, count: 2 })).toEqual([
      [100, 70],
      [100, 90],
    ]);
    expect(at({ ids: s.a, x: 5, y: 20, relativeTo: 'page' })).toEqual([[5, 20]]);
    // a top-level board: no default step to the right on the other axis
    expect(at({ ids: s.nav, y: 200 })).toEqual([[100, 200]]);
    expect(() => run(s, { ids: s.a, x: 5, dx: 5 })).toThrow(/either dx or x/);
  });
});
