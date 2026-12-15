import { describe, expect, it } from 'vitest';
import type { Gradient, HexColor } from '../../penpot.types';
import { linearGradientCss } from '../visual/fills';
import { gradientInPixels, linearFromBoxUnits, linearToBoxUnits } from './gradient-space';

const stops: Gradient['stops'] = [
  { color: '#ff0000' as HexColor, opacity: 1, offset: 0 },
  { color: '#0000ff' as HexColor, opacity: 1, offset: 1 },
];
const lin = (startX: number, startY: number, endX: number, endY: number): Gradient => ({
  type: 'linear',
  startX,
  startY,
  endX,
  endY,
  width: 1,
  stops,
});

/** The colour parameter (0 at start, 1 at end) a renderer gives the box point (u, v). */
function param(g: Gradient, u: number, v: number, w: number, h: number, svg: boolean): number {
  const sx = svg ? 1 : w;
  const sy = svg ? 1 : h;
  const dx = (g.endX - g.startX) * sx;
  const dy = (g.endY - g.startY) * sy;
  return ((u - g.startX) * sx * dx + (v - g.startY) * sy * dy) / (dx * dx + dy * dy);
}

describe('gradient-space: the SVG renderer (unit box) vs render-wasm (pixels)', () => {
  it('to-box units: the SVG renderer then paints every point as render-wasm did', () => {
    // 45deg on 352×80, as the import computes it (pixel space)
    const px = lin(0.1931818181818183, 1.85, 0.8068181818181817, -0.85);
    const box = linearToBoxUnits(px, 352, 80);
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [0.3, 0.7],
    ] as const)
      expect(param(box, u, v, 352, 80, true)).toBeCloseTo(param(px, u, v, 352, 80, false), 9);
    expect(linearFromBoxUnits(box, 352, 80)).toMatchObject({
      startX: expect.closeTo(px.startX, 9),
      endX: expect.closeTo(px.endX, 9),
      endY: expect.closeTo(px.endY, 9),
    });
  });

  it('a corner-to-corner gradient in the unit box is CSS `to top right` on any box', () => {
    // CSS `to top right` (atan(80 / 352) = 12.8deg): 0% at bottom-left, 100% at top-right
    expect(linearGradientCss(lin(0, 1, 1, 0), { width: 352, height: 80, renderer: 'svg' })).toBe(
      'linear-gradient(12.8deg, #ff0000 0%, #0000ff 100%)',
    );
    // render-wasm reads the same points in pixels: another angle, stops inside the box
    expect(linearGradientCss(lin(0, 1, 1, 0), { width: 352, height: 80 })).not.toContain('12.8deg');
  });

  it('identity on a square box and for radial gradients', () => {
    const g = lin(0.1, 0.9, 0.8, 0.2);
    expect(linearToBoxUnits(g, 50, 50)).toMatchObject({
      endX: expect.closeTo(0.8, 12),
      endY: expect.closeTo(0.2, 12),
    });
    const r: Gradient = { ...g, type: 'radial' };
    expect(gradientInPixels(r, { width: 300, height: 10, renderer: 'svg' })).toBe(r);
    expect(gradientInPixels(g, { width: 300, height: 10 })).toBe(g);
  });
});
