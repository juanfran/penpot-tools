import { describe, expect, it } from 'vitest';
import { foldSubtrees } from './report.ts';

const d = (kind: 'created' | 'deleted' | 'modified' | 'moved', path: string) =>
  ({ kind, id: path, name: path.split(' / ').at(-1)!, path }) as never;

describe('foldSubtrees', () => {
  it('folds created / deleted layers under a created / deleted parent, in order', () => {
    const out = foldSubtrees([
      d('deleted', 'Board'),
      d('deleted', 'Board / A'),
      d('deleted', 'Board / A / B'),
      d('modified', 'Other'),
      d('modified', 'Board / Kept'),
      d('created', 'New'),
      d('created', 'New / Child'),
    ]);
    expect(out.map((x) => `${x.kind} ${x.path}${x.inside ? ` +${x.inside}` : ''}`)).toEqual([
      'deleted Board +2',
      'modified Other',
      'modified Board / Kept',
      'created New +1',
    ]);
  });
});
