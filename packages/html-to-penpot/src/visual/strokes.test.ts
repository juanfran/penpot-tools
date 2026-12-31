import { describe, expect, it } from 'vitest';
import { style as neutral } from '../__fixtures__/style';
import type { PickedComputedStyle } from '../types';
import { splitBoxShadowList, strokesFromComputed } from './strokes';

const style = (overrides: Partial<PickedComputedStyle> = {}) =>
  neutral({ borderTopStyle: 'solid', ...overrides });

describe('strokesFromComputed', () => {
  it('returns no strokes when there is no border or box-shadow', () => {
    const r = strokesFromComputed(style({}));
    expect(r.strokes).toEqual([]);
    expect(r.consumedShadowIndices.size).toBe(0);
  });

  it('emits an inner stroke for a uniform border', () => {
    const r = strokesFromComputed(
      style({
        borderTopWidth: '2px',
        borderRightWidth: '2px',
        borderBottomWidth: '2px',
        borderLeftWidth: '2px',
        borderTopColor: 'rgb(46, 81, 196)',
        borderTopStyle: 'solid',
      }),
    );
    expect(r.strokes).toEqual([
      {
        strokeColor: '#2E51C4',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeWidth: 2,
        strokeAlignment: 'inner',
      },
    ]);
  });

  it('maps per-side borders to Penpot per-side stroke widths', () => {
    const r = strokesFromComputed(
      style({
        borderTopWidth: '2px',
        borderRightWidth: '0px',
        borderBottomWidth: '2px',
        borderLeftWidth: '0px',
      }),
    );
    expect(r.strokes).toEqual([
      {
        strokeColor: '#000000',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeWidth: 2,
        strokeAlignment: 'inner',
        strokeWidthTop: 2,
        strokeWidthRight: 0,
        strokeWidthBottom: 2,
        strokeWidthLeft: 0,
      },
    ]);
  });

  it('maps an inset ring (Chrome puts inset last) to an inner stroke', () => {
    const r = strokesFromComputed(style({ boxShadow: 'rgb(0, 0, 0) 0px 0px 0px 1px inset' }));
    expect(r.strokes).toEqual([
      {
        strokeColor: '#000000',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeWidth: 1,
        strokeAlignment: 'inner',
      },
    ]);
    expect(r.consumedShadowIndices.has(0)).toBe(true);
  });

  it('maps outline to an outer stroke', () => {
    const r = strokesFromComputed(
      style({ outlineStyle: 'solid', outlineWidth: '2px', outlineColor: 'rgb(255, 0, 0)' }),
    );
    expect(r.strokes[0]).toMatchObject({
      strokeWidth: 2,
      strokeAlignment: 'outer',
      strokeColor: '#FF0000',
    });
  });

  it('detects an outer stroke from the converter-style box-shadow', () => {
    const r = strokesFromComputed(style({ boxShadow: 'rgb(46, 81, 196) 0px 0px 0px 3px' }));
    expect(r.strokes).toEqual([
      {
        strokeColor: '#2E51C4',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeWidth: 3,
        strokeAlignment: 'outer',
      },
    ]);
    expect(r.consumedShadowIndices.has(0)).toBe(true);
  });

  it('does NOT consume real shadows (with blur or offset)', () => {
    const r = strokesFromComputed(style({ boxShadow: 'rgba(0, 0, 0, 0.4) 0px 4px 12px 0px' }));
    expect(r.strokes).toEqual([]);
    expect(r.consumedShadowIndices.size).toBe(0);
  });
});

describe('splitBoxShadowList', () => {
  it('splits comma-separated entries while respecting parens', () => {
    expect(
      splitBoxShadowList(
        'rgba(0, 0, 0, 0.4) 0px 4px 12px 0px, rgba(255, 255, 255, 0.1) 0px 0px 0px 1px',
      ),
    ).toEqual(['rgba(0, 0, 0, 0.4) 0px 4px 12px 0px', 'rgba(255, 255, 255, 0.1) 0px 0px 0px 1px']);
  });

  it('returns empty for none / empty', () => {
    expect(splitBoxShadowList('')).toEqual([]);
    expect(splitBoxShadowList('none')).toEqual([]);
  });

  it('handles a single entry', () => {
    expect(splitBoxShadowList('rgb(0, 0, 0) 0px 0px 0px 2px')).toEqual([
      'rgb(0, 0, 0) 0px 0px 0px 2px',
    ]);
  });
});
