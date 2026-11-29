import { describe, expect, it } from 'vitest';
import { boolPlaceholder } from './bool.ts';
import { computeShapeGeometry } from './shape-geometry.ts';

describe('boolPlaceholder', () => {
  it('covers the children points with empty content and identity transform', () => {
    const a = computeShapeGeometry({ x: 0, y: 0, width: 10, height: 10 });
    const b = computeShapeGeometry({ x: 5, y: 5, width: 10, height: 10 });
    const p = boolPlaceholder([a, b]);
    expect(p.selrect).toMatchObject({ x: 0, y: 0, width: 15, height: 15 });
    expect(p.content).toEqual([]);
    expect(p.transform).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  });
});
