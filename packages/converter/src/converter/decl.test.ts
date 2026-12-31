import { describe, expect, it } from 'vitest';
import { decl } from './decl';

// Only the entries with a rule of their own: the others print the value as given.
describe('decl', () => {
  it('emits opacity as a unitless number', () => {
    expect(decl.opacity(0.5)).toBe('opacity: 0.5;');
    expect(decl.opacity(0)).toBe('opacity: 0;');
  });

  it('formats numeric lengths via px() (drops zero decimals)', () => {
    expect(decl.left(10)).toBe('left: 10px;');
    expect(decl.top(0)).toBe('top: 0px;');
    expect(decl.width(100)).toBe('width: 100px;');
    expect(decl.height(50.5)).toBe('height: 50.5px;');
  });

  it('passes through CSS keyword lengths', () => {
    expect(decl.width('100%')).toBe('width: 100%;');
    expect(decl.height('auto')).toBe('height: auto;');
  });

  it('emits a single value when given a number', () => {
    expect(decl.padding(8)).toBe('padding: 8px;');
    expect(decl.margin(0)).toBe('margin: 0px;');
  });

  it('emits four-tuple form when given a tuple', () => {
    expect(decl.padding([4, 8, 12, 16])).toBe('padding: 4px 8px 12px 16px;');
    expect(decl.margin([10, 20, 30, 40])).toBe('margin: 10px 20px 30px 40px;');
  });

  it('emits gaps in px', () => {
    expect(decl.gap(10)).toBe('gap: 10px;');
    expect(decl.rowGap(8)).toBe('row-gap: 8px;');
    expect(decl.columnGap(12)).toBe('column-gap: 12px;');
  });

  it('emits border-radius as a single value or four-tuple', () => {
    expect(decl.borderRadius(12)).toBe('border-radius: 12px;');
    expect(decl.borderRadius([12, 8, 12, 8])).toBe('border-radius: 12px 8px 12px 8px;');
  });

  it('emits font-size in px', () => {
    expect(decl.fontSize(14)).toBe('font-size: 14px;');
  });

  it('emits letter-spacing in px (number argument)', () => {
    expect(decl.letterSpacing(2)).toBe('letter-spacing: 2px;');
    expect(decl.letterSpacing(0.5)).toBe('letter-spacing: 0.5px;');
  });
});
