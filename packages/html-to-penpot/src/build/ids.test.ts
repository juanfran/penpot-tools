import { describe, expect, it } from 'vitest';
import { mnode } from '../__fixtures__/style';
import { allocateIds } from './ids';

const A = '5a5b1f62-3c8e-4f8b-9e57-0c4c6b1d2e3f';

describe('allocateIds', () => {
  it('ignores data-id unless preserveIds is on', () => {
    const { ids } = allocateIds([
      mnode({ index: 0, parentIndex: null, dataAttrs: { 'data-id': A } }),
    ]);
    expect(ids[0]).not.toBe(A);
  });

  it('uses a valid data-id (lower-cased) and the legacy data-penpot-id', () => {
    const B = '6A5B1F62-3C8E-4F8B-9E57-0C4C6B1D2E3F';
    const { ids, warnings } = allocateIds(
      [
        mnode({ index: 0, parentIndex: null, dataAttrs: { 'data-id': A } }),
        mnode({ index: 1, parentIndex: 0, dataAttrs: { 'data-penpot-id': B } }),
      ],
      { preserveIds: true },
    );
    expect(ids).toEqual([A, B.toLowerCase()]);
    expect(warnings).toEqual([]);
  });

  it('gives a fresh id and warns for malformed and duplicated ids', () => {
    const { ids, warnings } = allocateIds(
      [
        mnode({ index: 0, parentIndex: null, dataAttrs: { 'data-id': A } }),
        mnode({ index: 1, parentIndex: 0, dataAttrs: { 'data-id': A, 'data-name': 'Twin' } }),
        mnode({ index: 2, parentIndex: 0, dataAttrs: { 'data-id': 'not-a-uuid' } }),
        mnode({
          index: 3,
          parentIndex: 0,
          dataAttrs: { 'data-id': '00000000-0000-0000-0000-000000000000' },
        }),
      ],
      { preserveIds: true },
    );
    expect(ids[0]).toBe(A);
    expect(new Set(ids).size).toBe(4);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('"Twin"');
    expect(warnings[0]).toContain('more than once');
  });
});
