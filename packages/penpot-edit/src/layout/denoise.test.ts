import { describe, expect, it } from 'vitest';
import { denoise } from './engine.ts';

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
