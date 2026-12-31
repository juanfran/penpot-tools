import { describe, it, expect } from 'vitest';
import { solidStrokeToStyle } from './strokes';
import type { Stroke, HexColor } from '../../penpot.types';

describe('solidStrokeToStyle', () => {
  it('returns empty string when stroke has no color or width', () => {
    expect(solidStrokeToStyle({})).toBe('');
  });

  it.each(['center', 'inner', undefined] as const)(
    '%s alignment is a border',
    (strokeAlignment) => {
      const stroke: Stroke = {
        strokeColor: '#ff0000' as HexColor,
        strokeWidth: 2,
        strokeStyle: 'solid',
        strokeAlignment,
      };
      expect(solidStrokeToStyle(stroke)).toBe('border: 2px solid #ff0000;');
    },
  );

  it.each(['dashed', 'dotted'] as const)(
    'maps strokeStyle %s to its border-style',
    (strokeStyle) => {
      const stroke: Stroke = {
        strokeColor: '#000000' as HexColor,
        strokeWidth: 1,
        strokeStyle,
      };
      expect(solidStrokeToStyle(stroke)).toBe(`border: 1px ${strokeStyle} #000000;`);
    },
  );

  it('uses rgba color when strokeOpacity is present', () => {
    const stroke: Stroke = {
      strokeColor: '#ff0000' as HexColor,
      strokeOpacity: 0.5,
      strokeWidth: 2,
      strokeAlignment: 'center',
    };
    expect(solidStrokeToStyle(stroke)).toBe('border: 2px solid rgba(255, 0, 0, 0.5);');
  });

  it('uses box-shadow for outer alignment', () => {
    const stroke: Stroke = {
      strokeColor: '#ff0000' as HexColor,
      strokeWidth: 3,
      strokeAlignment: 'outer',
    };
    const result = solidStrokeToStyle(stroke);
    expect(result).toBe('box-shadow: 0 0 0 3px #ff0000;');
  });

  it('uses rgba for outer alignment with opacity', () => {
    const stroke: Stroke = {
      strokeColor: '#ff0000' as HexColor,
      strokeOpacity: 0.5,
      strokeWidth: 2,
      strokeAlignment: 'outer',
    };
    expect(solidStrokeToStyle(stroke)).toBe('box-shadow: 0 0 0 2px rgba(255, 0, 0, 0.5);');
  });

  it('per-side widths (stroke-per-side) become one border shorthand per drawn side', () => {
    const underline: Stroke = {
      strokeColor: '#e3e6ee' as HexColor,
      strokeWidth: 0,
      strokeWidthTop: 0,
      strokeWidthRight: 0,
      strokeWidthBottom: 1,
      strokeWidthLeft: 0,
      strokeAlignment: 'inner',
      strokeStyle: 'solid',
    };
    expect(solidStrokeToStyle(underline)).toBe('border-bottom: 1px solid #e3e6ee;');
    expect(
      solidStrokeToStyle({ ...underline, strokeWidthTop: 2, strokeWidth: 2, strokeWidthLeft: 4 }),
    ).toBe(
      'border-top: 2px solid #e3e6ee; border-bottom: 1px solid #e3e6ee; border-left: 4px solid #e3e6ee;',
    );
  });

  it('equal per-side widths are one border', () => {
    const s: Stroke = {
      strokeColor: '#000000' as HexColor,
      strokeWidth: 2,
      strokeWidthTop: 2,
      strokeWidthRight: 2,
      strokeWidthBottom: 2,
      strokeWidthLeft: 2,
      strokeAlignment: 'inner',
    };
    expect(solidStrokeToStyle(s)).toBe('border: 2px solid #000000;');
  });
});
