import { describe, expect, it } from 'vitest';
import { style } from '../__fixtures__/style';
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { detectTightFlexRows } from './tight-flex';

function node(input: {
  index: number;
  parentIndex: number | null;
  childIndices?: number[];
  semanticTag?: string;
  dataName?: string;
  textContent?: string;
  textLines?: number;
  rectHeight?: number;
  rectWidth?: number;
  computedStyle?: PickedComputedStyle;
}): MeasuredNode {
  return {
    index: input.index,
    parentIndex: input.parentIndex,
    childIndices: input.childIndices ?? [],
    semanticTag: input.semanticTag ?? 'div',
    rect: { x: 0, y: 0, width: input.rectWidth ?? 60, height: input.rectHeight ?? 16 },
    computedStyle: input.computedStyle ?? style(),
    dataAttrs: input.dataName ? { 'data-name': input.dataName } : {},
    textContent: input.textContent,
    textLines: input.textLines,
  };
}

describe('detectTightFlexRows', () => {
  it('warns when text in a flex row wraps to two lines', () => {
    const parent = node({
      index: 0,
      parentIndex: null,
      childIndices: [1],
      dataName: 'Specs strip',
      computedStyle: style({ display: 'flex', flexDirection: 'row' }),
    });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: '2,840 sq ft',
      textLines: 2,
    });
    const warns = detectTightFlexRows([parent, child]);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('"2,840 sq ft"');
    expect(warns[0]).toContain('"Specs strip"');
  });

  it('does not warn for a single-line text in a flex row', () => {
    const parent = node({
      index: 0,
      parentIndex: null,
      childIndices: [1],
      computedStyle: style({ display: 'flex' }),
    });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: '4 bd',
      textLines: 1,
    });
    expect(detectTightFlexRows([parent, child])).toEqual([]);
  });

  it('does not warn for a stretched single-line text (the walker counted one line)', () => {
    const parent = node({
      index: 0,
      parentIndex: null,
      childIndices: [1],
      computedStyle: style({ display: 'flex' }),
    });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: 'Targeting',
      textLines: 1,
      rectHeight: 40,
    });
    expect(detectTightFlexRows([parent, child])).toEqual([]);
    expect(detectTightFlexRows([parent, { ...child, textLines: 2 }])).toHaveLength(1);
  });

  it('does not warn when the parent is a flex column', () => {
    const parent = node({
      index: 0,
      parentIndex: null,
      childIndices: [1],
      computedStyle: style({ display: 'flex', flexDirection: 'column' }),
    });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: 'Multi-line allowed',
      textLines: 3,
    });
    expect(detectTightFlexRows([parent, child])).toEqual([]);
  });

  it('does not warn when the text contains an explicit \\n', () => {
    const parent = node({
      index: 0,
      parentIndex: null,
      childIndices: [1],
      computedStyle: style({ display: 'flex' }),
    });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: 'Line one\nLine two',
      textLines: 2,
    });
    expect(detectTightFlexRows([parent, child])).toEqual([]);
  });

  it('does not warn for non-flex parents', () => {
    const parent = node({ index: 0, parentIndex: null, childIndices: [1] });
    const child = node({
      index: 1,
      parentIndex: 0,
      textContent: 'Wrapped',
      textLines: 2,
    });
    expect(detectTightFlexRows([parent, child])).toEqual([]);
  });
});
