import { describe, expect, it } from 'vitest';
import type { Shape, Uuid } from '@penpot-tools/converter/types';
import { shapesToAddChanges } from './builder';

const PAGE = '00000000-0000-0000-0000-000000000001' as Uuid;
const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
const s = (id: string, parentId: string) =>
  ({ id, parentId, frameId: parentId, type: 'rect' }) as unknown as Shape;

describe('shapesToAddChanges', () => {
  it('sends no index by default: the root is appended, i.e. on top of its siblings', () => {
    const changes = shapesToAddChanges([s('a', ROOT), s('b', 'a')], PAGE, {
      rootIds: ['a' as Uuid],
    });
    expect(changes.map((c) => (c as { index?: number }).index)).toEqual([undefined, undefined]);
  });

  it('gives only the roots an index when the caller asks for a slot', () => {
    const changes = shapesToAddChanges([s('a', ROOT), s('b', 'a'), s('c', ROOT)], PAGE, {
      rootIds: ['a' as Uuid, 'c' as Uuid],
      index: 3,
    });
    expect(changes.map((c) => (c as { index?: number }).index)).toEqual([3, undefined, 4]);
  });
});
