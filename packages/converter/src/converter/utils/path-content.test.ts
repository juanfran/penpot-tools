import { describe, expect, it } from 'vitest';
import { pathContentToD } from './path-content';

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
