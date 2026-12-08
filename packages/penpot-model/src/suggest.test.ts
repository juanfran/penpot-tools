import { describe, expect, it } from 'vitest';
import { didYouMeanNames, suggestNames } from './suggest.ts';

describe('suggestNames', () => {
  const tokens = ['color.primary', 'color.secondary', 'brand.primary', 'spacing.md', 'radius.sm'];

  it('finds a typo', () => {
    expect(suggestNames('color.primay', tokens)[0]).toBe('color.primary');
  });

  it('matches ignoring case and separators', () => {
    expect(suggestNames('Color Primary', tokens)[0]).toBe('color.primary');
  });

  it('suggests the same last segment in another group', () => {
    expect(suggestNames('accent.primary', tokens)).toEqual(['brand.primary', 'color.primary']);
  });

  it('suggests nothing for an unrelated name', () => {
    expect(suggestNames('shadow.xl', tokens)).toEqual([]);
    expect(didYouMeanNames('shadow.xl', tokens)).toBe('');
  });

  it('caps the list and formats it', () => {
    expect(
      didYouMeanNames('Button', ['Button/Primary', 'Button/Secondary', 'Buttons', 'Card'], 2),
    ).toBe('; did you mean "Buttons", "Button/Primary"?');
  });
});
