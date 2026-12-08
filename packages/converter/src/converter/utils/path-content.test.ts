import { describe, expect, it } from 'vitest';
import { compactPathD, pathContentToD, svgNum } from './path-content';

describe('pathContentToD', () => {
  it('passes Penpot read strings through', () => {
    expect(pathContentToD('M0.0,0.0L10.0,0.0Z')).toBe('M0.0,0.0L10.0,0.0Z');
  });

  it('serialises segment arrays (replica / local form)', () => {
    expect(
      pathContentToD([
        { command: 'move-to', params: { x: 0, y: -0 } },
        { command: 'line-to', params: { x: 10.5, y: 0 } },
        { command: 'curve-to', params: { c1x: 1, c1y: 2, c2x: 3, c2y: 4, x: 5, y: 6 } },
        { command: 'close-path' },
      ]),
    ).toBe('M0,0L10.5,0C1,2,3,4,5,6Z');
  });

  it('is empty for missing content', () => {
    expect(pathContentToD(undefined)).toBe('');
    expect(pathContentToD(null)).toBe('');
  });
});

describe('svgNum', () => {
  it('rounds to 2 decimals without trailing zeros or -0', () => {
    expect(svgNum(2613.30029296875)).toBe('2613.3');
    expect(svgNum(28.999471969196748)).toBe('29');
    expect(svgNum(0.125)).toBe('0.13');
    expect(svgNum(-0.001)).toBe('0');
    expect(svgNum(12)).toBe('12');
  });
});

describe('compactPathD', () => {
  it('shifts absolute commands into the box and rounds', () => {
    expect(compactPathD('M2575.0,-8164.0L2579.0,-8160.0L2575.0,-8156.0', 2575, -8164)).toBe(
      'M0 0L4 4L0 8',
    );
    expect(
      compactPathD(
        'M2613.0,-8159.5C2613.30029296875,-8159.5,2613.5,-8159.720703125,2613.5,-8160.0Z',
        2612.5,
        -8160.5,
      ),
    ).toBe('M0.5 1C0.8 1 1 0.78 1 0.5Z');
  });

  it('shifts H / V on their own axis and leaves relative commands alone (but the first m)', () => {
    expect(compactPathD('M10 10H20V30', 10, 10)).toBe('M0 0H10V20');
    expect(compactPathD('m10 10l5 5h2v-3z', 10, 10)).toBe('M0 0l5 5h2v-3Z');
  });

  it('expands extra moveto pairs into linetos of the same kind', () => {
    expect(compactPathD('M10 10 20 20', 10, 10)).toBe('M0 0L10 10');
    expect(compactPathD('m10 10 5 5', 10, 10)).toBe('M0 0l5 5');
  });

  it('serialises segment arrays too', () => {
    expect(
      compactPathD(
        [
          { command: 'move-to', params: { x: 100, y: 50 } },
          { command: 'line-to', params: { x: 110.123456, y: 50 } },
          { command: 'close-path' },
        ],
        100,
        50,
      ),
    ).toBe('M0 0L10.12 0Z');
  });

  it('returns null for data it does not shift (arcs, junk)', () => {
    expect(compactPathD('M0 0A5 5 0 0 1 10 10', 0, 0)).toBeNull();
    expect(compactPathD('M0 0L1', 0, 0)).toBeNull();
    expect(compactPathD('M0 0 X', 0, 0)).toBeNull();
  });
});
