import { describe, expect, it } from 'vitest';
import { resolveFillInHug } from './fill-in-hug';

const pad = { p1: 0, p2: 0, p3: 0, p4: 0 };
const row = (o: Record<string, unknown>) => ({
  id: 'row',
  type: 'frame',
  layout: 'flex',
  layoutFlexDir: 'row',
  layoutPadding: pad,
  layoutItemHSizing: 'fix',
  layoutItemVSizing: 'auto',
  width: 300,
  height: 37,
  ...o,
});
const board = (id: string, height: number, v = 'fill') => ({
  id,
  type: 'frame',
  layout: 'flex',
  width: 100,
  height,
  layoutItemHSizing: 'auto',
  layoutItemVSizing: v,
});

describe('resolveFillInHug', () => {
  it('gives the largest stretched child content sizing when nothing else sizes the line', () => {
    const shapes = [row({ shapes: ['a', 'b'] }), board('a', 37), board('b', 30)];
    resolveFillInHug(shapes);
    expect(shapes[1]!.layoutItemVSizing).toBe('auto');
    expect(shapes[2]!.layoutItemVSizing).toBe('fill');
  });

  it('keeps fill when another child sizes the line', () => {
    const text = {
      id: 't',
      type: 'text',
      growType: 'auto-width',
      height: 37,
      layoutItemVSizing: 'auto',
    };
    const shapes = [row({ shapes: ['a', 't'] }), board('a', 37), text];
    resolveFillInHug(shapes);
    expect(shapes[1]!.layoutItemVSizing).toBe('fill');
  });

  it('turns main-axis fill into content sizing in a hugging board', () => {
    const shapes = [
      row({ layoutItemHSizing: 'auto', layoutItemVSizing: 'fix', shapes: ['a', 'r'] }),
      { ...board('a', 37), layoutItemHSizing: 'fill' },
      { id: 'r', type: 'rect', width: 20, height: 20, layoutItemHSizing: 'fill' },
    ];
    resolveFillInHug(shapes);
    expect(shapes[1]!.layoutItemHSizing).toBe('auto');
    expect(shapes[2]!.layoutItemHSizing).toBe('fix');
  });

  it('leaves boards that do not hug alone', () => {
    const shapes = [row({ layoutItemVSizing: 'fix', shapes: ['a'] }), board('a', 37)];
    resolveFillInHug(shapes);
    expect(shapes[1]!.layoutItemVSizing).toBe('fill');
  });
});
