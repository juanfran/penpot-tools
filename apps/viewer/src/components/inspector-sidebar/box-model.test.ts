// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { extractBoxModel } from './box-model';

const borderOf = (style: string) =>
  extractBoxModel(`<div data-id="a" style="${style}"></div>`, 'a', 100, 50).border;

describe('extractBoxModel', () => {
  it('reads a stroke per side, as the converter writes it', () => {
    expect(borderOf('border-top: 2px solid #000; border-left: 4px solid #000;')).toEqual([
      2, 0, 0, 4,
    ]);
  });

  it('reads one stroke for the four sides', () => {
    expect(borderOf('border: 3px dashed #000;')).toEqual([3, 3, 3, 3]);
    expect(borderOf('color: red;')).toEqual([0, 0, 0, 0]);
  });
});
