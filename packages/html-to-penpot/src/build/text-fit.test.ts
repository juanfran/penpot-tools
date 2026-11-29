import { describe, expect, it } from 'vitest';
import { sizeOverridesCss } from '../measure/headless';
import type { MeasuredNode } from '../types';
import { mergeFittedNodes } from './text-fit';
import type { BuildTreeResult } from './tree';

const n = (
  index: number,
  tag: string,
  x: number,
  extra: Partial<MeasuredNode> = {},
): MeasuredNode =>
  ({
    index,
    parentIndex: index ? 0 : null,
    childIndices: [],
    semanticTag: tag,
    rect: { x, y: 0, width: 10, height: 10 },
    offsetWidth: 10,
    offsetHeight: 10,
    computedStyle: {},
    dataAttrs: {},
    ...extra,
  }) as MeasuredNode;

describe('sizeOverridesCss', () => {
  it('targets elements by their :nth-child path', () => {
    expect(
      sizeOverridesCss([
        { path: [0, 2], width: 87 },
        { path: [1], height: 17 },
      ]),
    ).toBe(
      '#penpot-inner > :nth-child(1) > :nth-child(3) { width: 87px !important; min-width: 0 !important; max-width: none !important; }\n' +
        '#penpot-inner > :nth-child(2) { height: 17px !important; min-height: 0 !important; max-height: none !important; }',
    );
  });
});

describe('mergeFittedNodes', () => {
  const tree = {
    nodes: [
      n(0, 'div', 0),
      n(1, 'p', 0),
      n(2, 'span', 0, { _chipSplitChild: true, parentIndex: 0 }),
    ],
    textJobs: [
      { nodeIndex: 1, growType: 'auto-width' },
      { nodeIndex: 2, growType: 'auto-height' },
    ],
  } as unknown as BuildTreeResult;

  it('takes the boxes of the second pass and pins the grow types', () => {
    const merged = mergeFittedNodes(
      [n(0, 'div', 0), n(1, 'p', 0, { textContent: 'Hi' })],
      [n(0, 'div', 5), n(1, 'p', 7, { textContent: 'Hi' })],
      tree,
    )!;
    expect(merged.map((m) => m.rect.x)).toEqual([5, 7]);
    expect(merged[1]!.pinnedGrowType).toBe('auto-width');
    // A chip text is pinned through its box (chip-split passes it on).
    expect(merged[0]!.dataAttrs['data-grow-type']).toBe('auto-height');
  });

  it('gives up when the walks differ', () => {
    expect(mergeFittedNodes([n(0, 'div', 0)], [n(0, 'div', 0), n(1, 'p', 0)], tree)).toBeNull();
    expect(mergeFittedNodes([n(0, 'div', 0)], [n(0, 'p', 0)], tree)).toBeNull();
  });
});
