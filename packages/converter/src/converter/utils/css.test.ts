import { describe, it, expect } from 'vitest';
import { num, numText, px, trimFloatNoise } from './css';

describe('px', () => {
  it('returns integer pixel string for whole numbers', () => {
    expect(px(120)).toBe('120px');
  });

  it('returns decimal pixel string for fractional values', () => {
    expect(px(12.5)).toBe('12.5px');
  });

  it('rounds to 2 decimal places', () => {
    expect(px(12.345)).toBe('12.35px');
  });

  it('omits trailing zeros after rounding', () => {
    expect(px(12.1)).toBe('12.1px');
  });

  it('handles zero', () => {
    expect(px(0)).toBe('0px');
  });

  it('handles negative values', () => {
    expect(px(-10)).toBe('-10px');
  });

  it('handles values that round to whole numbers', () => {
    expect(px(12.004)).toBe('12px');
  });
});

describe('float noise', () => {
  it('num rounds float32 noise to 4 decimals', () => {
    expect(num(0.20000000298023224)).toBe('0.2');
    expect(num(1.4285714285714286)).toBe('1.4286');
    expect(num(0.03999999910593033)).toBe('0.04');
    expect(num(-0.00000001)).toBe('0');
    expect(num(2)).toBe('2');
  });

  it('numText rounds numeric strings and keeps keywords', () => {
    expect(numText('1.3333333333333333')).toBe('1.3333');
    expect(numText('normal')).toBe('normal');
    expect(numText(1.5)).toBe('1.5');
  });

  it('trimFloatNoise rounds every long decimal in a value', () => {
    expect(trimFloatNoise('rgba(0, 0, 0, 0.20000000298023224)')).toBe('rgba(0, 0, 0, 0.2)');
    expect(trimFloatNoise('#ffffff@0.4000000059604645, 12.5px')).toBe('#ffffff@0.4, 12.5px');
  });
});
