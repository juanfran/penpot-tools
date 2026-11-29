import { describe, expect, it } from 'vitest';
import { frame, rect } from '../../testing/fixtures.ts';
import type { Objects } from '../model.ts';
import { compareTrees, IdMap } from './twins.ts';

function tree(fill: string, touched?: string[]) {
  const b = frame({ name: 'B', x: 0, y: 0, width: 10, height: 10 });
  const r = rect({
    name: 'R',
    parentId: b.id,
    frameId: b.id,
    fills: [{ fillColor: fill, fillOpacity: 1 }],
    ...(touched ? { touched } : {}),
  });
  (b as unknown as Record<string, unknown>)['shapes'] = [r.id];
  return { root: b.id, objects: { [b.id]: b, [r.id]: r } as unknown as Objects };
}

describe('twin comparison', () => {
  it('maps ids and reports real differences', () => {
    const a = tree('#000000');
    const b = tree('#000000');
    expect(compareTrees(a.objects, a.root, b.objects, b.root, new IdMap())).toEqual([]);
    const c = tree('#FF0000');
    expect(compareTrees(a.objects, a.root, c.objects, c.root, new IdMap())).toEqual([
      'R.fills[0].fillColor: "#000000" ≠ "#FF0000"',
    ]);
  });

  it('treats touched as a set and [] as absent', () => {
    const a = tree('#000000', []);
    const b = tree('#000000');
    expect(compareTrees(a.objects, a.root, b.objects, b.root, new IdMap())).toEqual([]);
    const c = tree('#000000', ['fill-group', 'name-group']);
    const d = tree('#000000', ['name-group', 'fill-group']);
    expect(compareTrees(c.objects, c.root, d.objects, d.root, new IdMap())).toEqual([]);
    expect(compareTrees(a.objects, a.root, c.objects, c.root, new IdMap())).toHaveLength(1);
  });
});
