import { describe, expect, it } from 'vitest';
import { noopOpsWarning, targetsLabel } from './noop.ts';

describe('noopOpsWarning', () => {
  it('groups ops by label and caps the list', () => {
    const ops = [2, 3, 5].map((index) => ({ index, label: 'override "Day row"' }));
    expect(noopOpsWarning([...ops, { index: 9, label: 'set "Alerts"' }], 14)).toBe(
      'nothing to change in 4 of 14 ops: #2, #3, #5 override "Day row"; #9 set "Alerts"',
    );
    const many = Array.from({ length: 20 }, (_, index) => ({ index, label: `x${index % 2}` }));
    expect(noopOpsWarning(many, 30, 4)).toBe(
      'nothing to change in 20 of 30 ops: #0, #2, #4, #6 x0 (+16 more)',
    );
    expect(noopOpsWarning([], 3)).toBe('');
    expect(targetsLabel(['"A"', '"B"', '"C"'])).toBe('"A" +2');
  });
});
