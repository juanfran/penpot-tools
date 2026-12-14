import { describe, expect, it } from 'vitest';
import { lineNamesOf, parsePart, placeGridItems, resolveAxis } from './grid-placement';

const none = new Map<string, number[]>();
const t = (count: number, names = none) => ({ count, names });

describe('grid line resolution', () => {
  it('parses computed placement values', () => {
    expect(parsePart('auto')).toEqual({ kind: 'auto' });
    expect(parsePart('-2')).toEqual({ kind: 'line', n: -2 });
    expect(parsePart('span 3')).toEqual({ kind: 'span', n: 3 });
    expect(parsePart('span a')).toEqual({ kind: 'span', n: 1, name: 'a' });
    expect(parsePart('2 a')).toEqual({ kind: 'line', n: 2, name: 'a' });
    expect(parsePart('hero')).toEqual({ kind: 'ident', name: 'hero' });
  });

  it('resolves lines, spans and conflicts as CSS does', () => {
    expect(resolveAxis('1', '-1', t(3))).toEqual({ definite: true, start: 1, end: 4 });
    expect(resolveAxis('3', '1', t(3))).toEqual({ definite: true, start: 1, end: 3 });
    expect(resolveAxis('2', '2', t(3))).toEqual({ definite: true, start: 2, end: 3 });
    expect(resolveAxis('span 2', 'span 3', t(3))).toEqual({ definite: false, span: 2 });
    expect(resolveAxis('span 2', '-1', t(3))).toEqual({ definite: true, start: 2, end: 4 });
    // past the start: an implicit line before line 1
    expect(resolveAxis('-5', 'auto', t(3))).toEqual({ definite: true, start: 0, end: 1 });
    // an area's lines, an unknown name (all implicit lines carry it)
    const names = new Map([
      ['hero-start', [1]],
      ['hero-end', [3]],
    ]);
    expect(resolveAxis('hero', 'hero', t(3, names))).toEqual({ definite: true, start: 1, end: 3 });
    expect(resolveAxis('zz', 'auto', t(3, names))).toEqual({ definite: true, start: 5, end: 6 });
  });

  it('reads line names of a template, repeat() expanded', () => {
    const { names, tracks } = lineNamesOf('[a] 50px [b c] 60px repeat(2, [r] 10px)');
    expect(tracks).toBe(4);
    expect(Object.fromEntries(names)).toEqual({ a: [1], b: [2], c: [2], r: [3, 4] });
  });
});

describe('grid placement', () => {
  it('auto-places spans past the columns a row-locked item makes', () => {
    const p = placeGridItems(
      [
        { columnStart: 'span 2' },
        { rowStart: 'span 2' },
        { rowStart: '2' },
        {},
        { columnStart: 'span 2' },
        { columnStart: '1', columnEnd: '-1', rowStart: '2' },
      ],
      { row: t(0), column: t(3) },
      { axis: 'row', dense: false },
    );
    expect(p.areas.map((a) => `${a.row}/${a.column} ${a.rowSpan}x${a.columnSpan}`)).toEqual([
      '1/1 1x2',
      '3/1 2x1',
      '2/4 1x1',
      '3/2 1x1',
      '3/3 1x2',
      '2/1 1x3',
    ]);
    expect(p.total).toEqual({ row: 4, column: 4 });
  });

  it('follows order, and dense packing fills the holes', () => {
    const items = [{}, { columnStart: 'span 3' }, { columnStart: 'span 2' }, {}, { order: -1 }];
    const sparse = placeGridItems(
      items,
      { row: t(0), column: t(3) },
      { axis: 'row', dense: false },
    );
    const dense = placeGridItems(items, { row: t(0), column: t(3) }, { axis: 'row', dense: true });
    // order: -1 goes first
    expect(sparse.areas[4]).toMatchObject({ row: 1, column: 1 });
    expect(sparse.areas[3]).toMatchObject({ row: 3, column: 3 });
    expect(dense.areas[3]).toMatchObject({ row: 1, column: 3 });
  });
});
