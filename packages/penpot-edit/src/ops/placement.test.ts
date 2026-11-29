import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, rect, roundTrip, seed } from './test-helpers.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

/** A flex board with A, B, C laid out (visual order) A, B, C; and a loose X. */
function scene(dir = 'row') {
  const f = makeFile();
  const p = f.pageId;
  const row = frame({
    name: 'Row',
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    layout: 'flex',
    layoutFlexDir: dir,
  });
  const kids = ['A', 'B', 'C'].map((name) =>
    rect({ name, parentId: row.id, frameId: row.id, width: 20, height: 20 }),
  );
  const x = rect({ name: 'X', x: 500, y: 0, width: 20, height: 20 });
  // Penpot lays a row out from the end of `shapes`: store them reversed so the flow is A, B, C
  seed(f, p, [row, ...(dir.endsWith('reverse') ? kids : [...kids].reverse()), x]);
  const id = Object.fromEntries([...kids, x].map((s) => [s.name as string, s.id])) as Record<
    string,
    Uuid
  >;
  return { f, p, row: row.id, id };
}

const flow = (s: ReturnType<typeof scene>, file: ReplicaFile = s.f, reverse = false) => {
  const list = (obj(file, s.p, s.row)['shapes'] as Uuid[]).map((x) => obj(file, s.p, x)['name']);
  return reverse ? list : list.reverse();
};

describe('index / above / below in a flex board are visual order', () => {
  for (const dir of ['row', 'column', 'row-reverse', 'column-reverse']) {
    const rev = dir.endsWith('reverse');
    it(`${dir}: reparent`, () => {
      const s = scene(dir);
      const at = (placement: Record<string, unknown>) =>
        flow(
          s,
          roundTrip(
            s.f,
            planEdit(s.f, {
              pageId: s.p,
              ops: [{ op: 'reparent', ids: s.id['X'], parent: s.row, ...placement }] as never,
            }),
          ),
          rev,
        );
      expect(at({ index: 0 })).toEqual(['X', 'A', 'B', 'C']);
      expect(at({ index: 1 })).toEqual(['A', 'X', 'B', 'C']);
      expect(at({ index: -1 })).toEqual(['A', 'B', 'C', 'X']);
      expect(at({})).toEqual(['A', 'B', 'C', 'X']);
      expect(at({ above: s.id['B'] })).toEqual(['A', 'X', 'B', 'C']);
      expect(at({ below: s.id['B'] })).toEqual(['A', 'B', 'X', 'C']);
    });
    it(`${dir}: reorder`, () => {
      const s = scene(dir);
      const at = (placement: Record<string, unknown>) =>
        flow(
          s,
          roundTrip(
            s.f,
            planEdit(s.f, {
              pageId: s.p,
              ops: [{ op: 'reorder', ids: s.id['C'], ...placement }] as never,
            }),
          ),
          rev,
        );
      expect(at({ index: 0 })).toEqual(['C', 'A', 'B']);
      expect(at({ index: 1 })).toEqual(['A', 'C', 'B']);
      expect(at({ above: s.id['A'] })).toEqual(['C', 'A', 'B']);
      expect(at({ below: s.id['A'] })).toEqual(['A', 'C', 'B']);
    });
  }

  it('no layout: layer order, as before', () => {
    const f = makeFile();
    const b = frame({ name: 'B', width: 300, height: 300 });
    const r = ['r1', 'r2', 'r3'].map((name) => rect({ name, parentId: b.id, frameId: b.id }));
    seed(f, f.pageId, [b, ...r]);
    const post = roundTrip(
      f,
      planEdit(f, { pageId: f.pageId, ops: [{ op: 'reorder', ids: r[2]!.id, index: 0 }] }),
    );
    expect(obj(post, f.pageId, b.id)['shapes'][0]).toBe(r[2]!.id);
  });
});
