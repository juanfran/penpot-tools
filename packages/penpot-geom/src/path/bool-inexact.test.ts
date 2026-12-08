import { describe, expect, it } from 'vitest';
import { boolContent, type BoolContentReport } from './bool-content.ts';
import { shapePathContent } from './shape-to-path.ts';

const circle = (x: number, y: number, w: number, h: number) =>
  shapePathContent(
    { type: 'circle', x, y, width: w, height: h, selrect: { x, y, width: w, height: h } },
    () => undefined,
  )!;

describe('boolContent report: coincident curves are flagged, crossings are not', () => {
  it('identical circles are inexact; crossing circles are exact', () => {
    for (const type of ['difference', 'intersection', 'exclude'] as const) {
      const r: BoolContentReport = {};
      boolContent(type, [circle(0, 0, 100, 100), circle(0, 0, 100, 100)], r);
      expect(r.inexact, type).toBe(true);
    }
    for (const type of ['union', 'difference', 'intersection', 'exclude'] as const) {
      const r: BoolContentReport = {};
      boolContent(type, [circle(0, 0, 100, 100), circle(50, 30, 100, 80)], r);
      expect(r.inexact, type).toBeUndefined();
    }
  });
});
