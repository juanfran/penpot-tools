import { describe, expect, it } from 'vitest';
import { SET_KEYS } from '@penpot-tools/penpot-edit';
import { _guides } from './resources.ts';
import { OP_SPECS, opNames, type OpsTool } from './tools/write/op-specs.ts';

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

describe('write guide vs op specs', () => {
  it('every op of every ops tool is named in its guide section', () => {
    const g = _guides.WRITE_GUIDE;
    const missing: string[] = [];
    for (const tool of Object.keys(OP_SPECS) as OpsTool[]) {
      const at = g.indexOf(`\n## ${tool}\n`);
      expect(at, tool).toBeGreaterThan(0);
      const end = g.indexOf('\n## ', at + 3);
      const section = g.slice(at, end < 0 ? undefined : end);
      for (const op of opNames(tool)) if (!section.includes(op)) missing.push(`${tool} ${op}`);
    }
    expect(missing).toEqual([]);
  });
});
