import { describe, expect, it } from 'vitest';
import type { ReplicaFile, WritePlan } from '@penpot-tools/penpot-edit';
import { shotIds } from './run.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';
const box = (id: string, x: number, y: number, width: number, height: number, parentId = ROOT) => ({
  id,
  parentId,
  selrect: { x, y, width, height },
});

function fileWith(objects: Record<string, unknown>): ReplicaFile {
  return { data: { pagesIndex: { p: { objects } } } } as unknown as ReplicaFile;
}
const plan = (rootIds: string[]): WritePlan =>
  ({
    changes: [],
    inverse: [],
    preconditions: [],
    diff: [],
    warnings: [],
    rootIds,
  }) as unknown as WritePlan;

describe('shotIds', () => {
  const objects = {
    [ROOT]: { id: ROOT, shapes: ['board', 'left', 'right', 'far'] },
    board: box('board', 0, 0, 1000, 800),
    left: box('left', 0, 900, 300, 120),
    right: box('right', 700, 900, 300, 120),
    far: box('far', 5000, 5000, 100, 100),
    child: box('child', 10, 10, 50, 50, 'board'),
  };

  it('draws untouched top-level neighbours inside the touched area, in paint order', () => {
    // A child of `board` and `right` changed: `left` lies between them and must
    // not vanish from the picture; `far` is outside and stays out.
    expect(shotIds(fileWith(objects), 'p', plan(['right', 'child']))).toEqual([
      'board',
      'left',
      'right',
    ]);
  });

  it('a single touched root draws only what overlaps it', () => {
    expect(shotIds(fileWith(objects), 'p', plan(['far']))).toEqual(['far']);
  });

  it('adds the screens of copies synced from an edited main', () => {
    const o = { ...objects, copy: box('copy', 20, 20, 10, 10, 'far') };
    const p = {
      ...plan(['child']),
      componentSync: { copies: 1, components: ['Button'] },
      diff: [
        {
          kind: 'modified',
          id: 'copy',
          name: 'Button',
          path: 'far / Button',
          attrs: ['synced from "Button"', 'fills'],
        },
      ],
    } as unknown as WritePlan;
    expect(shotIds(fileWith(o), 'p', p)).toContain('far');
    expect(shotIds(fileWith(o), 'p', p)).toContain('board');
  });
});
