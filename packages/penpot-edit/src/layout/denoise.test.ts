import { describe, expect, it } from 'vitest';
import { denoise, onlyDrift } from './engine.ts';

describe('denoise (sizes the layout pass writes)', () => {
  it('snaps float noise to the value it stands for, deep, and keeps real fractions', () => {
    expect(denoise(125.99999999999999)).toBe(126);
    expect(denoise(50.00000000000023)).toBe(50);
    expect(denoise(34.099999999999994)).toBe(34.1);
    expect(denoise(1 / 3)).toBe(1 / 3);
    expect(denoise(0.01)).toBe(0.01);
    expect(
      denoise({ selrect: { width: 20.000000000000004 }, points: [{ x: -1e-15, y: 2 }], name: 'a' }),
    ).toEqual({ selrect: { width: 20 }, points: [{ x: 0, y: 2 }], name: 'a' });
  });
});

describe('onlyDrift (reflowed layers not written)', () => {
  it('a layer the reflow moved or resized by less than 0.01px', () => {
    const at = (y: number) => ({
      x: 0,
      y,
      width: 10,
      height: 10,
      selrect: { x: 0, y, width: 10, height: 10 },
      points: [{ x: 0, y }],
    });
    expect(onlyDrift(at(0), at(-0.005))).toBe(true);
    expect(onlyDrift(at(0), at(-0.5))).toBe(false);
    expect(onlyDrift({ ...at(0), rotation: 0 }, { ...at(0), rotation: 90 })).toBe(false);
  });
});
