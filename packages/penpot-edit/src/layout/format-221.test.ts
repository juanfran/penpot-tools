/**
 * The layout rules Penpot 2.21 changed, next to what 2.20 does with the same
 * input (`v221`). `layout/conformance.test.ts` (`limitCases`) compares both
 * with the editor of each version.
 */
import { describe, expect, it } from 'vitest';
import type { ShapeRecord } from '../apply/util.ts';
import { solveFlexCljs } from './flex-cljs.ts';
import { solveFlex, type SizeBounds } from './flex.ts';
import { containerProps, itemProps } from './props.ts';
import { child, props } from './solver.testing.ts';

const box = { x: 0, y: 0, width: 200, height: 60 };
const pad = { top: 10, right: 10, bottom: 10, left: 10 };

/** The hugged board of three children (60 + 50 + 70 wide, 40 high) in both layouts. */
function hug(own: SizeBounds, v221: boolean, wrap = false) {
  const p = props({ columnGap: 8, rowGap: 8, padding: pad, wrap, justifyContent: 'start' });
  const children = [child('a', 60, 30), child('b', 50, 40), child('c', 70, 20)];
  const input = { box, props: p, autoW: true, autoH: true, children, v221, own };
  return [solveFlex(input), solveFlexCljs({ ...input, storedPadding: pad })];
}

describe('min / max of a board that fits its content', () => {
  it('2.21 keeps the board within them; 2.20 ignores them', () => {
    for (const size of hug({ minW: 300, maxH: 45 }, true))
      expect(size).toMatchObject({ width: 300, height: 45 });
    for (const size of hug({ minW: 300, maxH: 45 }, false))
      expect(size).toMatchObject({ width: 216, height: 60 });
  });

  it('a wrapping board breaks its lines at its max width, and its height follows', () => {
    // a + b = 118, c on a second line: 40 + 8 + 20 + padding
    for (const size of hug({ maxW: 160 }, true, true))
      expect(size).toMatchObject({ width: 160, height: 88 });
  });
});

describe('paddings and margins of type simple', () => {
  const s = {
    layout: 'flex',
    layoutPaddingType: 'simple',
    layoutPadding: { p1: 6, p2: 20, p3: 30, p4: 40 },
    layoutItemMargin: { m1: 1, m2: 2, m3: 3, m4: 4 },
    layoutItemMarginType: 'simple',
  } as unknown as ShapeRecord;

  it('2.21 takes the first two values for both sides, whatever the others say', () => {
    expect(containerProps(s, 'wasm', true).padding).toEqual({
      top: 6,
      right: 20,
      bottom: 6,
      left: 20,
    });
    for (const renderer of ['wasm', 'svg'] as const)
      expect(itemProps(s, renderer, true).margin).toEqual({ top: 1, right: 2, bottom: 1, left: 2 });
  });

  it('2.20 lays out with the four stored paddings (WASM)', () => {
    expect(containerProps(s, 'wasm', false).padding).toEqual({
      top: 6,
      right: 20,
      bottom: 30,
      left: 40,
    });
  });
});
