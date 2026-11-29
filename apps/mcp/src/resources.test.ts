import { describe, expect, it } from 'vitest';
import { SET_KEYS } from '@penpot-tools/penpot-edit';
import { _guides } from './resources.ts';

describe('write guide', () => {
  it('the edit set row lists exactly the keys `set` accepts', () => {
    const row = _guides.WRITE_GUIDE.split('\n').find((l) => l.startsWith('| set |'))!;
    const listed = row
      .replace(/^\| set \| `props` \(exact keys\): /, '')
      .replace(/ \|$/, '')
      .split(' ')
      .flatMap((k) => (k === 'r1..r4' ? ['r1', 'r2', 'r3', 'r4'] : [k]));
    for (const k of listed) expect(SET_KEYS, k).toContain(k);
    // `shadows` is an alias of `shadow`
    for (const k of SET_KEYS.filter((x) => x !== 'shadows')) expect(listed, k).toContain(k);
  });
});
