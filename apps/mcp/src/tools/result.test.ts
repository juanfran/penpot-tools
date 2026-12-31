import { describe, expect, it } from 'vitest';
import { PenpotApiError } from '@penpot-tools/penpot-edit';
import { errorText } from './result.ts';

describe('errorText', () => {
  it('a save Penpot refused says which rule and which layer', () => {
    const err = new PenpotApiError('update-file-v2', 400, {
      type: 'validation',
      code: 'referential-integrity',
      hint: 'error on validating file referential integrity',
      details: [{ code: 'duplicate-ref', hint: 'Two children of this copy…', shapeId: 'abc' }],
    });
    expect(errorText(err, 'edit')).toBe(
      'edit: Penpot refused update-file-v2 (HTTP 400 referential-integrity). ' +
        '(error on validating file referential integrity: duplicate-ref at layer abc (Two children of this copy…))',
    );
  });
});
