import { describe, expect, it } from 'vitest';
import { planLibrary } from '../library/ops.ts';
import { planPages } from '../pages/pages.ts';
import { makeFile } from '../testing/index.ts';
import { planTokens } from '../tokens/ops.ts';
import { labelError, PlanError } from './context.ts';
import { planEdit } from './plan.ts';

/** Input of the wrong shape must come out as an op-indexed PlanError, never a raw TypeError. */
function refusal(run: () => unknown): PlanError {
  try {
    run();
  } catch (err) {
    expect(err, String(err)).toBeInstanceOf(PlanError);
    return err as PlanError;
  }
  throw new Error('expected a refusal');
}

describe('op-labelled planner errors', () => {
  it('tokens: an object where a list of sets goes names the op', () => {
    const f = makeFile();
    const e = refusal(() =>
      planTokens(f, [
        { op: 'create-set', name: 'Core' },
        { op: 'create-theme', name: 'Light', sets: { Core: 'enabled' } as never },
      ]),
    );
    expect(e.errors[0]).toMatch(/^op #1 \(create-theme\): unexpected input \(TypeError: /);
    // one op: still labelled for a runtime error
    const one = refusal(() =>
      planTokens(f, { op: 'create-theme', name: 'Light', sets: 'Core' as never }),
    );
    expect(one.errors[0]).toMatch(/^op #0 create-theme Light: unexpected input \(TypeError/);
  });

  it('a plain Error gets the op label; a refusal of one op keeps its text', () => {
    const f = makeFile();
    const e = refusal(() =>
      planTokens(f, [
        { op: 'create-set', name: 'A' },
        { op: 'import-dtcg', json: 3 },
      ]),
    );
    expect(e.errors[0]).toBe('op #1 (import-dtcg): a DTCG document must be a JSON object');
    expect(refusal(() => planTokens(f, { op: 'delete-set', set: 'Nope' })).errors[0]).toMatch(
      /^token set "Nope" not found/,
    );
  });

  it('edit, library and pages loops label what they throw', () => {
    const f = makeFile();
    const edit = refusal(() =>
      planEdit(f, { pageId: f.pageId, ops: [{ op: 'hide', ids: 3 as never }] }),
    );
    expect(edit.errors[0]).toMatch(/^op #0 \(hide\): /);
    const lib = refusal(() =>
      planLibrary(f, [
        { op: 'add-color', name: 'A', color: '#fff' },
        { op: 'add-color', name: 3 as never, color: '#000' },
      ]),
    );
    expect(lib.errors[0]).toMatch(/^op #1 \(add-color\): unexpected input \(TypeError/);
    const pages = refusal(() =>
      planPages(f, [{ op: 'rename', pageId: f.pageId, name: 3 as never }]),
    );
    expect(pages.errors[0]).toMatch(/^op #0 \(rename\): /);
  });

  it('labelError keeps errors that already carry the label', () => {
    const e = new PlanError(['op #0 (move): x']);
    expect(labelError(e, 'op #0 (move)')).toBe(e);
    expect(labelError('nope', 'op #0 (move)')).toBe('nope');
  });
});
