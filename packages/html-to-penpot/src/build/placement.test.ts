import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { placeFreeSpot } from './placement';

const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` as Uuid;

describe('placeFreeSpot', () => {
  it('puts the first board at the origin of an empty page', () => {
    expect(placeFreeSpot({ [ROOT]: { id: ROOT, type: 'frame', shapes: [] } }, 100, 100)).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('goes right of all top-level content, top-aligned, 100px away', () => {
    const objects = {
      [ROOT]: { id: ROOT, type: 'frame', shapes: [id(1), id(2)] },
      [id(1)]: { id: id(1), parentId: ROOT, selrect: { x: -50, y: 40, width: 300, height: 200 } },
      // Rotated: its points reach further right than its selrect.
      [id(2)]: {
        id: id(2),
        parentId: ROOT,
        selrect: { x: 400, y: 10, width: 100, height: 100 },
        points: [
          { x: 450, y: -10 },
          { x: 520, y: 60 },
          { x: 450, y: 130 },
          { x: 380, y: 60 },
        ],
      },
      // A child of a board does not count (its parent does).
      [id(3)]: { id: id(3), parentId: id(1), selrect: { x: 5000, y: 0, width: 10, height: 10 } },
    };
    expect(placeFreeSpot(objects, 300, 300)).toEqual({ x: 620, y: -10 });
  });

  it('works from a plain list without a root entry', () => {
    expect(
      placeFreeSpot([{ id: id(1), parentId: ROOT, x: 0, y: 0, width: 10, height: 10 }], 5, 5, {
        gap: 20,
      }),
    ).toEqual({ x: 30, y: 0 });
  });
});
