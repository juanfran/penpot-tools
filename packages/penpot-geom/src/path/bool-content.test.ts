import { describe, expect, it } from 'vitest';
import { boolContent } from './bool-content.ts';
import { parsePathData } from './parse.ts';
import { serializePathData } from './serialize.ts';
import { boolShapeContent, pathShapeGeometry, shapePathContent } from './shape-to-path.ts';

// Exactness against the backend (`reg-objects` → `update-bool-shape`) is
// pinned live by penpot-edit `ops/bool.conformance.ts`; these pin the shapes.
const A = parsePathData('M0,0L100,0L100,100L0,100L0,0');
const B = parsePathData('M50,30L150,30L150,70L50,70L50,30');

describe('boolContent (Penpot calculate-content)', () => {
  it('two overlapping rects, every operation', () => {
    const run = (k: Parameters<typeof boolContent>[0]) => serializePathData(boolContent(k, [A, B]));
    expect(run('union')).toBe('M100,70L100,100L0,100L0,0L100,0L100,30L150,30L150,70L100,70');
    expect(run('difference')).toBe('M50,30L50,70L100,70L100,100L0,100L0,0L100,0L100,30L50,30');
    expect(run('intersection')).toBe('M100,30L100,70L50,70L50,30L100,30');
    expect(run('exclude')).toBe(
      'M0,0L100,0L100,30L100,70L100,100L0,100L0,0M50,30L50,70L100,70L150,70L150,30L100,30L50,30',
    );
  });

  it('one operand is returned as is; none is empty', () => {
    expect(boolContent('union', [A])).toEqual(A);
    expect(boolContent('union', [])).toEqual([]);
  });
});

describe('shapes as paths', () => {
  const rect = {
    id: 'r',
    type: 'rect',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    selrect: { x: 0, y: 0, width: 100, height: 100 },
  };
  const circle = {
    id: 'c',
    type: 'circle',
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    selrect: { x: 50, y: 50, width: 100, height: 100 },
  };
  const hidden = {
    ...rect,
    id: 'h',
    x: 500,
    selrect: { x: 500, y: 0, width: 100, height: 100 },
    hidden: true,
  };
  const objects: Record<string, object> = { r: rect, c: circle, h: hidden };
  const lookup = (id: string) => objects[id] as never;

  it('rect (radius clamped) and ellipse outlines', () => {
    expect(serializePathData(shapePathContent(rect, lookup)!)).toBe('M0,0L100,0L100,100L0,100Z');
    expect(serializePathData(shapePathContent(rect, lookup, undefined, true)!)).toBe(
      'M0,0L100,0L100,100L0,100L0,0',
    );
    const rounded = shapePathContent({ ...rect, r1: 80, r2: 80, r3: 80, r4: 80 }, lookup)!;
    // two 80px radii on a 100px side are scaled down to 50
    expect(rounded[1]).toMatchObject({ command: 'curve-to', params: { x: 50, y: 0 } });
    const c = shapePathContent(circle, lookup)!;
    expect(c.map((s) => s.command)).toEqual([
      'move-to',
      'curve-to',
      'curve-to',
      'curve-to',
      'curve-to',
    ]);
    expect(c[0]).toMatchObject({ params: { x: 100, y: 50 } });
  });

  it('a bool of its visible children, with its selrect from the result', () => {
    const bool = { id: 'b', type: 'bool', boolType: 'union', shapes: ['r', 'c', 'h'] };
    const content = boolShapeContent(bool, lookup);
    const g = pathShapeGeometry(bool, content);
    expect(g.selrect).toMatchObject({ x: 0, y: 0, width: 150, height: 150 });
    expect(shapePathContent({ ...bool }, lookup)).not.toEqual(content); // nested: hidden kept (Penpot)
  });

  it('a bool whose shapes do not meet stays at its centre', () => {
    const at = { x: 300, y: 400, width: 20, height: 40 };
    const turned = { transform: { a: -1, b: 0, c: 0, d: -1, e: 0, f: 0 } };
    const g = pathShapeGeometry({ id: 'b', type: 'bool', selrect: at, ...turned } as never, []);
    expect(g.selrect.x).toBeCloseTo(310, 1);
    expect(g.selrect.y).toBeCloseTo(420, 1);
    expect(g.selrect.width).toBeCloseTo(0.01);
    const before = pathShapeGeometry({ id: 'b', type: 'bool', selrect: at } as never, [], true);
    expect(before.selrect).toMatchObject({ x: 0, y: 0 });
  });
});
